"""Bilingual (German/English) SunTax summaries from recorded profile data and calculation snapshots."""
from __future__ import annotations

import io
import json
from datetime import datetime, timezone
from decimal import Decimal, InvalidOperation
from html import escape
from typing import Any

from app.core.config import settings


def _mapping(value):
    if isinstance(value, str):
        try:
            value = json.loads(value)
        except (ValueError, TypeError):
            return {}
    return value if isinstance(value, dict) else {}


def _raw(value):
    return value.get('value') if isinstance(value, dict) and 'value' in value else value


def _number(value):
    try:
        result = Decimal(str(_raw(value)))
        return result if result.is_finite() else None
    except (InvalidOperation, ValueError, TypeError):
        return None


def _text(value, missing: str = 'Nicht angegeben'):
    value = _raw(value)
    return str(value) if value is not None and str(value).strip() else missing


def _chf(value, missing: str = 'Nicht angegeben'):
    number = _number(value)
    return missing if number is None else f"CHF {number:,.2f}".replace(',', "'")


def _pick(data, *keys):
    return next((data[k] for k in keys if _raw(data.get(k)) is not None), None)


_ASSET_LABELS = {
    'de': {
        'real_estate': 'Liegenschaft',
        'vehicles': 'Fahrzeug',
        'other_assets': 'Übriger Vermögenswert',
        'life_insurance_value': 'Lebensversicherung (Rückkaufswert)',
        'pillar2_capital': 'Kapital Säule 2 (BVG)',
        'pillar3a_capital': 'Kapital Säule 3a',
        'bank_account': 'Bankkonto',
        'securities_account': 'Wertschriftendepot',
    },
    'en': {
        'real_estate': 'Real Estate',
        'vehicles': 'Vehicle',
        'other_assets': 'Other Asset',
        'life_insurance_value': 'Life Insurance Value',
        'pillar2_capital': 'Pillar 2 Capital',
        'pillar3a_capital': 'Pillar 3a Capital',
        'bank_account': 'Bank Account',
        'securities_account': 'Securities Account',
    },
}


def generate_tax_return_pdf(tax_return: Any, profile: Any, calculation: Any, lang: str = "de") -> bytes:
    """
    Render a high-contrast black-on-white postal declaration dossier in German ('de', default)
    or English ('en') conforming to Zurich postal filing requirements (Barcode-Blatt, AHV + Name on
    every page, date & signature fields).
    """
    import re
    from reportlab.lib import colors
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.styles import ParagraphStyle
    from reportlab.platypus import SimpleDocTemplate, Paragraph, Spacer, Table, TableStyle, PageBreak
    from reportlab.graphics.barcode import createBarcodeDrawing
    from reportlab.graphics.barcode.qr import QrCodeWidget
    from reportlab.graphics.shapes import Drawing

    locale = "en" if str(lang or "de").strip().lower().startswith("en") else "de"
    is_de = locale == "de"
    missing_lbl = 'Nicht angegeben' if is_de else 'Not provided'

    def t(de_txt: str, en_txt: str) -> str:
        return de_txt if is_de else en_txt

    personal = _mapping(getattr(profile, 'personal_data', None))
    income = _mapping(getattr(profile, 'income_data', None))
    deductions = _mapping(getattr(profile, 'deductions_data', None))
    wealth = _mapping(getattr(profile, 'wealth_data', None))
    liabilities = _mapping(getattr(profile, 'liabilities_data', None))
    details = _mapping(getattr(calculation, 'calculation_details', None))
    results = _mapping(getattr(calculation, 'results', None)) or _mapping(details.get('results')) or details

    def result(*keys):
        value = _pick(results, *keys)
        if value is not None:
            return value
        return next((getattr(calculation, k, None) for k in keys if getattr(calculation, k, None) is not None), None)

    canton = _text(getattr(tax_return, 'canton_code', None), missing_lbl)
    year = _text(getattr(tax_return, 'tax_year', None), missing_lbl)
    brand_name = settings.get_brand_config()["brand_name"]
    municipality = _text(getattr(tax_return, 'municipality_name', None), missing_lbl)
    muni_code = _text(getattr(tax_return, 'municipality_code', None), '261' if canton == 'ZH' else 'all')
    reference = str(getattr(tax_return, 'id', missing_lbl))

    first_n = _raw(personal.get('first_name')) or ''
    last_n = _raw(personal.get('last_name')) or ''
    taxpayer_name = f"{first_n} {last_n}".strip() or str(personal.get('name') or missing_lbl)
    ahv_number = str(_pick(personal, 'ahv_number', 'vn') or missing_lbl)

    output = io.BytesIO()
    doc_title = f'{brand_name} {canton} {year} ' + t('Steuererklärung Dossier', 'Tax Return Dossier')
    doc = SimpleDocTemplate(
        output,
        pagesize=A4,
        leftMargin=42,
        rightMargin=42,
        topMargin=58,
        bottomMargin=48,
        title=doc_title,
        author=brand_name,
    )
    width = A4[0] - 84

    # High-contrast black-on-white styling for cantonal scanning centers
    ink = colors.black
    muted = colors.HexColor('#222222')
    border_color = colors.black
    bg_subtle = colors.HexColor('#F2F2F2')
    bg_card = colors.HexColor('#FAFAFA')

    styles = {
        'body': ParagraphStyle('body', fontName='Helvetica', fontSize=8.5, leading=12, textColor=ink),
        'title': ParagraphStyle('title', fontName='Helvetica-Bold', fontSize=18, leading=22, textColor=ink, spaceAfter=4),
        'section': ParagraphStyle('section', fontName='Helvetica-Bold', fontSize=11, leading=14, textColor=ink, spaceBefore=12, spaceAfter=6, keepWithNext=True),
        'small': ParagraphStyle('small', fontName='Helvetica', fontSize=7.5, leading=10.5, textColor=muted),
        'amount': ParagraphStyle('amount', fontName='Helvetica', fontSize=8.5, leading=12, textColor=ink, alignment=2),
    }

    def p(value, style='body'):
        return Paragraph(escape(_text(value, missing_lbl)), styles[style])

    story = []

    def section(title):
        story.append(p(title, 'section'))

    def table(headers, rows, proportions=(0.70, 0.30), money_last=False):
        data = [[p(h, 'small') for h in headers]]
        for row in rows:
            data.append([p(v, 'amount' if money_last and i == len(row) - 1 else 'body') for i, v in enumerate(row)])
        tbl = Table(data, colWidths=[width * n for n in proportions], repeatRows=1, hAlign='LEFT')
        tbl.setStyle(TableStyle([
            ('BACKGROUND', (0, 0), (-1, 0), bg_subtle),
            ('ROWBACKGROUNDS', (0, 1), (-1, -1), [colors.white, bg_card]),
            ('VALIGN', (0, 0), (-1, -1), 'TOP'),
            ('LEFTPADDING', (0, 0), (-1, -1), 6),
            ('RIGHTPADDING', (0, 0), (-1, -1), 6),
            ('TOPPADDING', (0, 0), (-1, -1), 5),
            ('BOTTOMPADDING', (0, 0), (-1, -1), 5),
            ('LINEBELOW', (0, 0), (-1, 0), 1, border_color),
            ('GRID', (0, 0), (-1, -1), 0.5, colors.HexColor('#CCCCCC')),
        ]))
        story.append(tbl)

    def recorded(data, fields, extra_key=None, empty_msg='Keine Beträge erfasst'):
        rows = [(label, _chf(_pick(data, *keys), missing_lbl)) for label, keys in fields if _pick(data, *keys) is not None]
        extras = data.get(extra_key, []) if extra_key else []
        for item in extras if isinstance(extras, list) else []:
            if isinstance(item, dict):
                rows.append((_text(item.get('description'), missing_lbl), _chf(item.get('amount'), missing_lbl)))
        return rows or [(empty_msg, missing_lbl)]

    # ── 1. BARCODE-BLATT (Mandatory Sheet for Postal Submission) ───────────────
    story.append(p(t('BARCODE-BLATT ZUR STEUERERKLÄRUNG', 'BARCODE SHEET FOR TAX RETURN'), 'title'))
    story.append(p(
        t(
            f'Kanton {canton}  ·  Gemeinde {municipality} (BFS {muni_code})  ·  Steuerjahr {year}',
            f'Canton {canton}  ·  Municipality {municipality} (BFS {muni_code})  ·  Tax Year {year}',
        ),
        'body',
    ))
    story.append(Spacer(1, 10))

    # Generate 1D Code128 barcode and 2D QR Code
    ahv_digits = re.sub(r'[^0-9]', '', ahv_number)
    barcode_val = f"{year}-{canton}-{muni_code}-{ahv_digits}" if ahv_digits else f"{year}-{canton}-{muni_code}"
    qr_payload = f"SUNTAX|{canton}|{year}|BFS:{muni_code}|AHV:{ahv_number}|NAME:{taxpayer_name}|REF:{reference[:18]}"

    try:
        bc_dwg = createBarcodeDrawing("Code128", value=barcode_val[:28], width=340, height=45, barHeight=32, barWidth=1.1)

        qr_widget = QrCodeWidget(qr_payload)
        bounds = qr_widget.getBounds()
        bw = bounds[2] - bounds[0]
        bh = bounds[3] - bounds[1]
        qr_dwg = Drawing(70, 70, transform=[70.0 / bw, 0, 0, 70.0 / bh, 0, 0])
        qr_dwg.add(qr_widget)

        bc_table = Table([[bc_dwg, qr_dwg]], colWidths=[width * 0.76, width * 0.24])
        bc_table.setStyle(TableStyle([
            ('VALIGN', (0, 0), (-1, -1), 'MIDDLE'),
            ('ALIGN', (0, 0), (0, 0), 'LEFT'),
            ('ALIGN', (1, 0), (1, 0), 'RIGHT'),
            ('BOX', (0, 0), (-1, -1), 1, border_color),
            ('TOPPADDING', (0, 0), (-1, -1), 6),
            ('BOTTOMPADDING', (0, 0), (-1, -1), 6),
            ('LEFTPADDING', (0, 0), (-1, -1), 8),
            ('RIGHTPADDING', (0, 0), (-1, -1), 8),
            ('BACKGROUND', (0, 0), (-1, -1), colors.white),
        ]))
        story.append(bc_table)
    except Exception:
        pass

    story.append(Spacer(1, 10))
    table(
        [t('STEUERDATEN / METADATEN', 'TAX DECLARATION METADATA'), t('WERT', 'VALUE')],
        [
            (t('Steuerpflichtige Person', 'Taxpayer'), taxpayer_name),
            (t('AHV-Nummer', 'AHV / AVS number'), ahv_number),
            (t('Steuerjahr / Kanton', 'Tax year / Canton'), f'{year} / {canton}'),
            (t('Wohnsitzgemeinde (BFS)', 'Municipality (BFS)'), f'{municipality} (BFS {muni_code})'),
            (t('Dossier-Referenz', 'Dossier Reference'), reference),
        ],
        proportions=(0.40, 0.60),
    )
    story.append(Spacer(1, 10))

    story.append(p(
        t(
            'DRUCKVORSCHRIFTEN FÜR DEN POSTVERSAND (KANTON ZÜRICH):\n'
            '• Ausdruck zwingend schwarz auf weiss auf weissem Standardpapier (A4).\n'
            '• Dieses Barcode-Blatt muss bei der postalischen Einreichung zuoberst auf die Steuererklärung gelegt werden.\n'
            '• Das Dossier muss auf den dafür vorgesehenen Zeilen datiert und eigenhändig unterschrieben werden.\n'
            '• Lege die erforderlichen Belege (Lohnausweis, Säule 3a, Bankauszüge) dem Dossier bei.',
            'PRINTING & MAILING INSTRUCTIONS (CANTON ZURICH):\n'
            '• Must be printed in high-contrast black on white on standard white A4 paper.\n'
            '• This barcode sheet must be placed at the very top of your tax return dossier.\n'
            '• The dossier must be dated and signed by hand on the designated signature lines.\n'
            '• Include required supporting receipts (salary certificate, Pillar 3a, bank statements).',
        ),
        'small',
    ))
    story.append(Spacer(1, 10))

    bc_sig_data = [
        [
            p(t('Ort, Datum:\n\n__________________________________', 'Place, Date:\n\n__________________________________'), 'small'),
            p(t('Unterschrift Steuerpflichtige Person:\n\n__________________________________', 'Signature of Taxpayer:\n\n__________________________________'), 'small'),
        ]
    ]
    bc_sig_table = Table(bc_sig_data, colWidths=[width * 0.45, width * 0.55])
    bc_sig_table.setStyle(TableStyle([
        ('VALIGN', (0, 0), (-1, -1), 'TOP'),
        ('BACKGROUND', (0, 0), (-1, -1), bg_card),
        ('BOX', (0, 0), (-1, -1), 1, border_color),
        ('TOPPADDING', (0, 0), (-1, -1), 6),
        ('BOTTOMPADDING', (0, 0), (-1, -1), 8),
        ('LEFTPADDING', (0, 0), (-1, -1), 8),
        ('RIGHTPADDING', (0, 0), (-1, -1), 8),
    ]))
    story.append(bc_sig_table)

    story.append(PageBreak())

    # ── 2. HAUPTTEIL: Steuererklärung Zusammenfassung (Entwurf) ───────────────
    story.extend([
        p(t('Zusammenfassung Steuererklärung', 'Tax Return Summary'), 'title'),
        p(t(f'Steuerjahr {year}  /  Kanton {canton}  /  {municipality}', f'Tax year {year}  /  Canton {canton}  /  {municipality}')),
        Spacer(1, 8),
        p(
            t(
                f'Erstellt durch {brand_name} zu deiner Prüfung. Diese Zusammenfassung dient der Vorbereitung und dem Postversand. Die Angaben aus der gespeicherten Berechnung sind Schätzwerte.',
                f'Prepared by {brand_name} for your review. This summary is for preparation and postal filing. Figures from the saved calculation are estimates.',
            ),
            'small',
        ),
    ])

    section(t('01  Persönliche Angaben', '01  Taxpayer details'))
    address = ', '.join(str(_raw(personal[k])) for k in ('address_street', 'address_zip', 'address_city') if _raw(personal.get(k))) or personal.get('address')
    table(
        [t('PROFIL', 'PROFILE'), t('ERFASSTER WERT', 'RECORDED VALUE')],
        [
            (t('Name', 'Name'), taxpayer_name),
            (t('Adresse', 'Address'), address),
            (t('Geburtsdatum', 'Date of birth'), _pick(personal, 'date_of_birth', 'birth_date')),
            (t('AHV-Nummer', 'AHV / AVS number'), ahv_number),
            (t('Zivilstand', 'Marital status'), _pick(personal, 'civil_status', 'marital_status')),
        ],
    )

    section(t('02  Gespeicherte Steuerschätzung', '02  Saved tax estimate'))
    wealth_tax = result('wealth_tax')
    if wealth_tax is None:
        parts = [_number(result(k)) for k in ('wealth_tax_canton', 'wealth_tax_municipal')]
        if all(v is not None for v in parts):
            wealth_tax = sum(parts)
    table(
        [t('KOMPONENTE', 'COMPONENT'), t('GESCHÄTZTER BETRAG', 'ESTIMATED AMOUNT')],
        [
            (t('Steuerbares Einkommen', 'Taxable income'), _chf(result('taxable_income'), missing_lbl)),
            (t('Steuerbares Vermögen', 'Taxable wealth'), _chf(result('taxable_wealth'), missing_lbl)),
            (t('Direkte Bundessteuer', 'Federal income tax'), _chf(result('federal_income_tax'), missing_lbl)),
            (t('Staatssteuer (Kanton)', 'Cantonal income tax'), _chf(result('cantonal_income_tax'), missing_lbl)),
            (t('Gemeindesteuer', 'Municipal income tax'), _chf(result('municipal_income_tax'), missing_lbl)),
            (t('Vermögenssteuer', 'Wealth tax'), _chf(wealth_tax, missing_lbl)),
            (t('Kirchensteuer', 'Church tax'), _chf(result('church_tax'), missing_lbl)),
            (t('Personalsteuer', 'Personal tax'), _chf(result('personal_tax'), missing_lbl)),
            (t('Geschätzte Gesamtsteuer - gespeichertes Ergebnis', 'Total estimated tax - saved result'), _chf(result('total_tax', 'total_tax_due'), missing_lbl)),
        ],
        money_last=True,
    )
    story.append(Spacer(1, 8))
    story.append(
        p(
            t(
                f"Berechnungsdatum: {_text(getattr(calculation, 'calculated_at', None), missing_lbl)}. Regelversion: {_text(getattr(calculation, 'rule_version', None), missing_lbl)}. Nach Änderungen am Profil bitte neu berechnen.",
                f"Calculation date: {_text(getattr(calculation, 'calculated_at', None), missing_lbl)}. Rule version: {_text(getattr(calculation, 'rule_version', None), missing_lbl)}. Profile entries below may differ from the saved calculation if edited afterwards; recalculate after changes.",
            ),
            'small',
        )
    )

    story.append(PageBreak())
    story.append(p(t('Erfasste Finanzen', 'Your recorded finances'), 'title'))
    story.append(
        p(
            t(
                'Dies sind deine Profileinträge und keine verbindliche Anerkennung von Abzügen. Fehlende Beträge werden nicht stillschweigend auf null gesetzt.',
                'These are profile entries, not a determination of allowable deductions. Missing amounts are not assumed to be zero.',
            ),
            'small',
        )
    )
    section(t('03  Einkünfte', '03  Income'))
    table(
        [t('EINKOMMENSKATEGORIE', 'INCOME CATEGORY'), t('ERFASSTER BETRAG', 'RECORDED AMOUNT')],
        recorded(
            income,
            [
                (t('Erwerbseinkommen', 'Employment income'), ('employment_income', 'gross_salary', 'total_employment_income')),
                (t('Erwerbseinkommen Partner(in)', 'Spouse employment income'), ('employment_income_spouse',)),
                (t('Selbstständige Erwerbstätigkeit', 'Self-employment'), ('self_employment_income',)),
                (t('Renten / Pensionen', 'Pensions'), ('pension_income',)),
                (t('Mieterträge', 'Rental income'), ('rental_income',)),
                (t('Dividendenerträge', 'Dividends'), ('dividend_income',)),
                (t('Zinserträge', 'Interest'), ('interest_income',)),
                (t('Gemeldete Kapitalgewinne', 'Capital gains reported'), ('capital_gains',)),
                (t('Erhaltene Unterhaltsbeiträge', 'Alimony received'), ('alimony_received',)),
            ],
            'other_income',
            empty_msg=t('Keine Beträge erfasst', 'No amounts recorded'),
        ),
        money_last=True,
    )
    section(t('04  Erfasste Abzüge', '04  Deductions entered'))
    table(
        [t('ABZUGSKATEGORIE', 'DEDUCTION CATEGORY'), t('ERFASSTER BETRAG', 'RECORDED AMOUNT')],
        recorded(
            deductions,
            [
                (t('Übrige Berufskosten', 'Professional expenses'), ('professional_expenses',)),
                (t('Fahrkosten Arbeitsweg', 'Commuting'), ('travel_expenses',)),
                (t('Auswärtige Verpflegung', 'Meals'), ('meal_expenses',)),
                (t('Einkäufe / Beiträge Säule 2 (BVG)', 'Pillar 2 contributions'), ('pillar2_contributions',)),
                (t('Beiträge Säule 3a', 'Pillar 3a contributions'), ('pillar3a_contributions',)),
                (t('Krankenkassen- / Versicherungsprämien', 'Health insurance premiums'), ('health_insurance_premiums',)),
                (t('Krankheits- und Unfallkosten', 'Medical expenses'), ('medical_expenses',)),
                (t('Drittbetreuungskosten Kinder', 'Childcare'), ('childcare_expenses',)),
                (t('Gemeinnützige Spenden', 'Donations'), ('donations',)),
                (t('Schuldzinsen', 'Debt interest'), ('debt_interest',)),
                (t('Aus- und Weiterbildungskosten', 'Education'), ('education_expenses',)),
                (t('Geleistete Unterhaltsbeiträge', 'Alimony paid'), ('alimony_paid',)),
            ],
            'other_deductions',
            empty_msg=t('Keine Beträge erfasst', 'No amounts recorded'),
        ),
        money_last=True,
    )

    story.append(PageBreak())
    story.append(p(t('Vermögen & Schulden', 'Assets & liabilities'), 'title'))
    section(t('05  Erfasstes Vermögen', '05  Recorded assets'))
    labels_map = _ASSET_LABELS[locale]
    asset_rows = []
    for acc in wealth.get('bank_accounts', []) if isinstance(wealth.get('bank_accounts'), list) else []:
        if isinstance(acc, dict):
            lbl = ' / '.join(_text(acc[k], missing_lbl) for k in ('bank_name', 'iban') if acc.get(k)) or labels_map['bank_account']
            asset_rows.append((lbl, _chf(_pick(acc, 'balance_chf', 'balance'), missing_lbl)))

    sec_source = wealth.get('securities') or wealth.get('securities_positions') or []
    for s in sec_source if isinstance(sec_source, list) else []:
        if isinstance(s, dict):
            lbl = ' / '.join(_text(s[k], missing_lbl) for k in ('name', 'broker_name', 'isin') if s.get(k)) or labels_map['securities_account']
            asset_rows.append((lbl, _chf(_pick(s, 'value_chf', 'total_value_chf', 'value'), missing_lbl)))

    for key, name_keys, value_keys in [
        ('real_estate', ('address',), ('market_value', 'value')),
        ('vehicles', ('description',), ('value',)),
        ('other_assets', ('description',), ('value',)),
    ]:
        for item in wealth.get(key, []) if isinstance(wealth.get(key), list) else []:
            if isinstance(item, dict):
                label = ' / '.join(_text(item[k], missing_lbl) for k in name_keys if item.get(k)) or labels_map[key]
                asset_rows.append((label, _chf(_pick(item, *value_keys), missing_lbl)))

    for key in ('life_insurance_value', 'pillar2_capital', 'pillar3a_capital'):
        if wealth.get(key) is not None:
            asset_rows.append((labels_map[key], _chf(wealth[key], missing_lbl)))
    table(
        [t('VERMÖGENSWERT / KONTO', 'ASSET / ACCOUNT'), t('ERFASSTER WERT (CHF)', 'RECORDED CHF VALUE')],
        asset_rows or [(t('Kein Vermögen erfasst', 'No assets recorded'), missing_lbl)],
        money_last=True,
    )
    if wealth.get('inheritance_gift_received') is not None:
        story.append(p(t(
            f"Ziffer 50: Im Steuerjahr erhaltene Erbschaften und Schenkungen: {_chf(wealth['inheritance_gift_received'], missing_lbl)}",
            f"Item 50: Inheritance and gifts received during the tax year: {_chf(wealth['inheritance_gift_received'], missing_lbl)}",
        )))
    story.append(
        p(
            t(
                'Erfasste Vermögenswerte sind nicht automatisch vollständig steuerbar. Liegenschaften und Vorsorgeguthaben unterliegen den jeweiligen Bewertungsregeln; massgeblich ist die gespeicherte Berechnung.',
                'Asset entries are not automatically taxable. Property values and pension capital require their applicable tax treatment; refer to the saved calculation.',
            ),
            'small',
        )
    )

    section(t('06  Schulden', '06  Debts'))
    debt_rows = []
    for key in ('mortgages', 'loans'):
        for item in liabilities.get(key, []) if isinstance(liabilities.get(key), list) else []:
            if isinstance(item, dict):
                debt_rows.append((_text(item.get('lender'), missing_lbl), _chf(item.get('outstanding_balance'), missing_lbl)))
    if liabilities.get('other_liabilities') is not None:
        debt_rows.append((t('Übrige Schulden', 'Other liabilities'), _chf(liabilities['other_liabilities'], missing_lbl)))
    table(
        [t('GLÄUBIGER / VERBINDLICHKEIT', 'LENDER / LIABILITY'), t('ERFASSTER SALDO', 'RECORDED BALANCE')],
        debt_rows or [(t('Keine Schulden erfasst', 'No debts recorded'), missing_lbl)],
        money_last=True,
    )

    submission_portals = {
        'ZH': ('eTax.zh / zhservices.ch', 'Kantonales Steueramt Zürich / Gemeindesteueramt'),
        'BE': ('TaxMe-Online via BE-Login (taxme.ch)', 'Steuerverwaltung des Kantons Bern'),
        'ZG': ('eTax.zug (zg.ch/steuerverwaltung)', 'Kantonale Steuerverwaltung Zug'),
        'BS': ('BalTax / eTax Basel-Stadt (steuerverwaltung.bs.ch)', 'Steuerverwaltung Basel-Stadt'),
        'AG': ('SmartTax / EasyTax (ag.ch/steuern)', 'Kantonales Steueramt Aargau'),
        'SG': ('eTax.sg (sg.ch/steuern)', 'Kantonales Steueramt St. Gallen'),
        'SZ': ('eTax.sz (sz.ch/steuern)', 'Kantonales Steueramt Schwyz'),
    }
    default_portal = (t('Kantonales Steuerportal', 'Cantonal Tax Portal'), f'Kantonale Steuerverwaltung {canton}')
    portal_info = submission_portals.get(canton, default_portal)

    section(t('07  Einreichungshinweise: Selbstdeklaration (Art. 110 DBG)', '07  Filing Information: Self-Declaration (Art. 110 DBG)'))
    story.append(
        p(
            t(
                f'Rechtliche Grundlage: Selbstdeklaration gemäss Art. 110 DBG (Bundesgesetz über die direkte Bundessteuer). '
                f'Dieses Dokument ist ein Deklarationsdossier und eine Berechnungshilfe zur Vorbereitung deiner Steuererklärung und stellt keine Veranlagung durch eine Steuerbehörde dar. '
                f'Du reichst deine Steuererklärung eigenverantwortlich über das kantonale Portal des Kantons {canton} ein ({portal_info[0]}) '
                f'oder unterzeichnest die Druckfassung zur postalischen Zustellung an: {portal_info[1]}. '
                f'Die verbindliche Veranlagung und Festsetzung der Steuerfaktoren erfolgt ausschliesslich durch die zuständige kantonale Steuerbehörde.',
                f'Legal basis: Self-declaration pursuant to Art. 110 DBG (Swiss Federal Act on Direct Federal Taxation). '
                f'This document is a declaration dossier and preparation aid for your tax return; it is not an assessment issued by a tax authority. '
                f'You are responsible for filing through Canton {canton}\'s portal ({portal_info[0]}) '
                f'or signing the declaration for postal submission to: {portal_info[1]}. '
                f'Binding tax assessment and final tax factor determination rest exclusively with the competent cantonal tax authority.',
            )
        )
    )
    story.append(Spacer(1, 8))

    sig_data = [
        [
            p(t('Ort, Datum:\n\n__________________________________', 'Place, Date:\n\n__________________________________'), 'small'),
            p(t('Unterschrift Steuerpflichtige Person:\n\n__________________________________', 'Signature of Taxpayer:\n\n__________________________________'), 'small'),
        ],
        [
            p('', 'small'),
            p(t('Unterschrift Ehepartner / eingetr. Partner (bei gemeinsam veranlagten Paaren):\n\n__________________________________', 'Signature of Spouse / Registered Partner (for joint returns):\n\n__________________________________'), 'small'),
        ]
    ]
    sig_table = Table(sig_data, colWidths=[width * 0.45, width * 0.55])
    sig_table.setStyle(TableStyle([
        ('VALIGN', (0, 0), (-1, -1), 'TOP'),
        ('BACKGROUND', (0, 0), (-1, -1), bg_card),
        ('BOX', (0, 0), (-1, -1), 1, border_color),
        ('TOPPADDING', (0, 0), (-1, -1), 6),
        ('BOTTOMPADDING', (0, 0), (-1, -1), 8),
        ('LEFTPADDING', (0, 0), (-1, -1), 8),
        ('RIGHTPADDING', (0, 0), (-1, -1), 8),
    ]))
    story.append(sig_table)
    story.append(Spacer(1, 8))
    story.append(
        p(
            t(
                'Erforderliche Belege (Lohnausweis, Säule 3a, Bankauszüge) sind der Steuererklärung beizulegen.',
                'Requisite supporting documents (salary certificate, Pillar 3a, bank statements) must accompany this declaration.',
            ),
            'small',
        )
    )
    breakdown = getattr(calculation, 'breakdown', None) or results.get('breakdown') or details.get('breakdown') or []
    if isinstance(breakdown, list) and breakdown:
        story.append(PageBreak())
        story.append(p(t('Berechnungsdetails', 'Calculation details'), 'title'))
        story.append(
            p(
                t(
                    'Alle nachstehenden Positionen stammen direkt aus der gespeicherten Berechnung. Die Regelreferenzen werden von der Berechnungs-Engine geliefert.',
                    'All line items below are reproduced from the saved calculation. Rule references are supplied by the calculation engine.',
                ),
                'small',
            )
        )
        story.append(Spacer(1, 12))
        table(
            [t('POSITION', 'LINE ITEM'), t('BETRAG', 'AMOUNT'), t('REGELREFERENZ', 'RULE REFERENCE')],
            [
                (item.get('label'), _chf(item.get('amount'), missing_lbl), item.get('rule_reference') or item.get('rule_key'))
                for item in breakdown if isinstance(item, dict)
            ],
            (0.48, 0.22, 0.30),
        )

    header_badge = t('STEUERERKLÄRUNG ZUSAMMENFASSUNG (ENTWURF)', 'TAX RETURN SUMMARY (DRAFT)')
    ref_label = t('Referenz', 'Reference')
    page_label = t('Seite', 'Page')

    def page_frame(canvas, document):
        canvas.saveState()
        canvas.setFillColor(colors.black)

        # Running Header (Line 1: App + Year + Canton + Municipality)
        canvas.setFont('Helvetica-Bold', 8.5)
        canvas.drawString(42, A4[1] - 28, f'{brand_name} · Steuererklärung {year} ({canton} / {municipality})')
        canvas.setFont('Helvetica', 7.5)
        canvas.drawRightString(A4[0] - 42, A4[1] - 28, header_badge)

        # Running Header (Line 2: Taxpayer name and AHV on EVERY page)
        canvas.setFont('Helvetica-Bold', 8)
        canvas.drawString(42, A4[1] - 39, f'{t("Steuerpflichtig", "Taxpayer")}: {taxpayer_name}')
        canvas.setFont('Helvetica', 8)
        canvas.drawString(250, A4[1] - 39, f'AHV: {ahv_number}')
        canvas.drawRightString(A4[0] - 42, A4[1] - 39, f'{page_label} {document.page}')

        canvas.setStrokeColor(colors.black)
        canvas.setLineWidth(0.6)
        canvas.line(42, A4[1] - 43, A4[0] - 42, A4[1] - 43)

        # Running Footer
        canvas.setStrokeColor(colors.HexColor('#CCCCCC'))
        canvas.setLineWidth(0.5)
        canvas.line(42, 36, A4[0] - 42, 36)
        canvas.setFillColor(colors.HexColor('#333333'))
        canvas.setFont('Helvetica', 7)
        canvas.drawString(42, 26, f'{ref_label}: {reference[:32]}  |  {taxpayer_name}  |  AHV: {ahv_number}')
        canvas.drawRightString(A4[0] - 42, 26, f'{datetime.now(timezone.utc):%Y-%m-%d} UTC  |  Dossier Postversand')
        canvas.restoreState()

    doc.build(story, onFirstPage=page_frame, onLaterPages=page_frame)
    return output.getvalue()
