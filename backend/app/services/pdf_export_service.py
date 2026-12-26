"""Bilingual (German/English) SunTax summaries from recorded profile data and calculation snapshots."""
from __future__ import annotations

import io
import json
from datetime import datetime, timezone
from decimal import Decimal, InvalidOperation, ROUND_DOWN
from html import escape
from pathlib import Path
from typing import Any

from app.core.config import settings
from app.services.rules_data_service import rules_data_service
from app.services.filing_mapping_service import get_form_document, get_form_mapping
from app.services.tax_engine_service import _adapt_profile
from app.services.xml_export_service import get_reported_primary_salary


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


def _whole_chf(value, missing: str):
    number = _number(value)
    return missing if number is None else f"CHF {int(number.to_integral_value(rounding=ROUND_DOWN)):,}".replace(',', "'")


def _pick(data, *keys):
    return next((data[k] for k in keys if _raw(data.get(k)) is not None), None)


_FILING_CONFIG = json.loads(
    (Path(__file__).resolve().parents[1] / "data" / "filing_pdf.json").read_text(encoding="utf-8")
)


def get_filing_guide(tax_return, profile, calculation):
    """Return the same year-specific transfer values for the web view and PDF."""
    config = _FILING_CONFIG["cantons"].get(tax_return.canton_code, {})
    document = get_form_document(tax_return.canton_code, tax_return.tax_year)
    source = document.get("source")
    details = _mapping(getattr(calculation, "calculation_details", None))
    income = _mapping(getattr(profile, "income_data", None))

    def whole_franc(value):
        number = _number(value)
        return None if number is None else int(number.to_integral_value(rounding=ROUND_DOWN))

    deduction_levels = {
        level: {item["code"]: item.get("amount") for item in details.get(f"{level}_deductions_list") or []
                if isinstance(item, dict) and item.get("code")}
        for level in ("canton", "federal")
    }
    breakdown = {line["rule_key"]: line.get("amount") for line in details.get("breakdown", [])
                 if isinstance(line, dict) and line.get("rule_key")}
    deductions = _mapping(getattr(profile, "deductions_data", None))
    wealth = _mapping(getattr(profile, "wealth_data", None))
    adapted = _adapt_profile(profile, tax_return=tax_return) if profile else None
    stages = {}
    gross = _number(_pick(breakdown, "gross_income") or details.get("gross_income"))
    for level, data in deduction_levels.items():
        total = _number(details.get(f"{level}_deductions_total"))
        if total is None or gross is None:
            continue
        excluded = sum((_number(data.get(key)) or Decimal(0)) for key in ("medical_expenses", "donations", "child_deduction", "support_deduction", "married_deduction"))
        regular = total - excluded
        net = gross - regular
        adjusted = whole_franc(net) - (whole_franc(data.get("medical_expenses")) or 0) - (whole_franc(data.get("donations")) or 0)
        taxable = _pick(details, "canton_taxable_income", "cantonal_taxable_income", "taxable_income") if level == "canton" else details.get("federal_taxable_income")
        stages[level] = {"regular": regular, "net": net, "adjusted": adjusted, "taxable": taxable}
    assets = {
        "securities": adapted.bank_accounts_balance + adapted.securities_tax_value if adapted else None,
        "cash": (_number(_pick(wealth, "cash", "cash_value")) or Decimal(0)) + (_number(_pick(wealth, "gold_value", "precious_metals_value")) or Decimal(0)),
        "life_insurance": wealth.get("life_insurance_value"),
        "vehicle": sum((_number(item.get("value") if isinstance(item, dict) else item) or Decimal(0)) for item in wealth.get("vehicles") or []),
        "other": sum((_number(_pick(item, "value", "value_chf") if isinstance(item, dict) else item) or Decimal(0)) for item in wealth.get("other_assets") or []),
        "debt": abs(_number(breakdown.get("liabilities")) or Decimal(0)),
    }
    rows = []
    personal = _mapping(getattr(profile, "personal_data", None))
    pension = deductions.get("has_pillar2", personal.get("has_pillar2"))
    if pension is not None and source:
        rows.append({"mapping_key": "personal.pension_fund_member", "page": 1, "number": "pension_fund_member", "ziffer": "Seite 1",
                     "de": "Ordentliche Beiträge an die Pensionskasse (2. Säule)",
                     "en": "Regular occupational pension contributions (Pillar 2)",
                     "form_label": "Ordentliche Beiträge an die Pensionskasse (2. Säule)",
                     "plain_label": "Beiträge im Steuerjahr", "source_label": "Steuerprofil",
                     "text": "Ja" if pension else "Nein", "text_en": "Yes" if pension else "No"})
    if source:
        for index, child in enumerate(personal.get("children") or []):
            if not isinstance(child, dict):
                continue
            name = child.get("name") or " ".join(str(child.get(k) or "") for k in ("first_name", "last_name")).strip()
            birth = child.get("date_of_birth") or child.get("birth_year")
            value = " · ".join(str(v) for v in (name, birth, child.get("address"), child.get("school_or_company"), child.get("education_end")) if v)
            if child.get("alimony_other_person") is not None:
                value += " · Unterhalt anderer Elternteil: " + ("Ja" if child["alimony_other_person"] else "Nein")
            if value:
                outside = (child.get("residence") or deductions.get("child_residence") or personal.get("child_residence")) == "other"
                label_de = "Kinder ausserhalb des Haushalts" if outside else "Kinder im Haushalt"
                label_en = "Children outside household" if outside else "Children in household"
                rows.append({"mapping_key": "personal.children_in_household", "page": 1, "number": f"child_{index + 1}", "ziffer": "Seite 1",
                             "de": label_de, "en": label_en,
                             "form_label": label_de, "plain_label": "Name und Geburtsdatum/-jahr",
                             "source_label": "Steuerprofil", "text": value, "text_en": value})
    spouse_pension = _mapping(deductions.get("spouse_work")).get("has_pillar2")
    is_married = str(personal.get("civil_status") or personal.get("marital_status") or "").lower() in ("married", "verheiratet", "registered_partnership")
    if source and is_married and spouse_pension is not None:
        rows.append({"mapping_key": "personal.pension_fund_member", "page": 1, "number": "pension_fund_member_p2",
                     "ziffer": "Seite 1", "de": "Pensionskasse Person 2", "en": "Partner 2 pension fund",
                     "form_label": "Ordentliche Beiträge an die Pensionskasse (2. Säule) · Person 2",
                     "plain_label": "Beiträge im Steuerjahr", "source_label": "Steuerprofil",
                     "text": "Ja" if spouse_pension else "Nein", "text_en": "Yes" if spouse_pension else "No"})
    for index, person in enumerate(personal.get("supported_persons") or []):
        if not source or not isinstance(person, dict):
            continue
        name = " ".join(str(person.get(k) or "") for k in ("first_name", "last_name")).strip()
        details_text = " · ".join(str(v) for v in (name, person.get("birth_year"), person.get("address"), whole_franc(person.get("support_amount"))) if v)
        if details_text:
            rows.append({"mapping_key": "personal.supported_persons", "page": 1, "number": f"supported_{index+1}",
                         "ziffer": "Seite 1", "de": "Unterstützte Personen", "en": "Supported persons",
                         "form_label": "Unterstützte Personen", "plain_label": "Name, Geburtsjahr, Adresse, Unterstützungsbetrag",
                         "source_label": "Steuerprofil", "text": details_text, "text_en": details_text})
    mapping = get_form_mapping(tax_return.canton_code, tax_return.tax_year)
    for field in document.get("guide_fields", []) if source else []:
        canonical = mapping.get(field.get("mapping_key"), {})
        field = {**field, "form_label": canonical.get("form_label", field["form_label"]),
                 "plain_label": canonical.get("plain_label", field["plain_label"])}
        keys = field["keys"]
        if field["number"] in ("101","103","131","136","137","141","143","240","261","263") and not is_married:
            continue
        if field["source"] == "income":
            if field["number"] == "101" and _mapping(getattr(profile, "deductions_data", None)).get("spouse_works") == "no":
                continue
            value = get_reported_primary_salary(income) if field["number"] == "100" else _pick(income, *keys)
            if adapted and field["number"] in ("160", "161"):
                value = adapted.alimony_received if field["number"] == "160" else adapted.child_alimony_received
                if not value:
                    value = None
            values = {"amount": whole_franc(value)}
        elif field["source"] == "other_income":
            other = income.get("other_income_items") or income.get("other_income")
            value = sum((_number(item.get("amount")) or Decimal(0)) for item in other if isinstance(item, dict)) if isinstance(other, list) else other
            values = {"amount": whole_franc(value)}
        elif field["source"] == "stage":
            values = {level: whole_franc(_pick(data, *keys)) for level, data in stages.items()}
        elif field["source"] in ("asset", "wealth", "profile_deduction"):
            data = {"asset": assets, "wealth": wealth, "profile_deduction": deductions}[field["source"]]
            values = {"amount": whole_franc(_pick(data, *keys))}
        elif field["source"] in ("child_deduction", "child_deduction_external"):
            external = deductions.get("child_residence", personal.get("child_residence")) == "other"
            outside = field["source"] == "child_deduction_external"
            amount_key = "external_amount" if outside else "home_amount"
            values = {}
            for level, data in deduction_levels.items():
                child_item = next((item for item in details.get(f"{level}_deductions_list") or [] if item.get("code") == "child_deduction"), {})
                amount = child_item.get(amount_key) if amount_key in child_item else (_pick(data, *keys) if external == outside else None)
                values[level] = whole_franc(amount)
        elif field["source"] == "calculation":
            values = {"amount": whole_franc(_pick(breakdown, *keys))}
        elif field["source"] == "deduction_sum":
            values = {}
            for level, data in deduction_levels.items():
                amounts = [_number(data[key]) for key in keys if key in data]
                present = [amount for amount in amounts if amount is not None]
                values[level] = whole_franc(sum(present)) if present else None
        else:
            values = {level: whole_franc(_pick(data, *keys)) for level, data in deduction_levels.items()}
        values = {key: value for key, value in values.items() if value is not None and value != 0}
        if values:
            rows.append({key: field[key] for key in ("page", "number", "de", "en")} | {
                "mapping_key": field.get("mapping_key"),
                "ziffer": field.get("ziffer", field["number"]),
                "form_label": field.get("form_label", field["de"]) + (" · Person 1" if field["number"] in ("100", "102", "130", "134", "135", "140", "142", "220", "260", "262") else " · Person 2" if field["number"] in ("101", "103", "131", "136", "137", "141", "143", "240", "261", "263") else ""),
                "plain_label": field.get("plain_label", field["de"]),
                "source_label": "Steuerprofil" if field["source"] == "income" else "Steuerberechnung",
            } | values)
    return {"mode": config.get("mode", document.get("mode", _FILING_CONFIG["default_mode"])),
            "source": source, "rows": rows, "attachments_checklist": document.get("attachments_checklist", []),
            "signature_instruction": "Ort, Datum und Unterschrift: in der kantonalen Steuersoftware abschliessen." if source else None}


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


def _render_filing_guide(tax_return, profile, calculation, lang, documents, guide):
    from reportlab.lib import colors
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.styles import ParagraphStyle
    from reportlab.platypus import SimpleDocTemplate, Paragraph, Spacer, KeepTogether

    de = lang != "en"
    def t(german, english):
        return german if de else english

    output = io.BytesIO()
    title = t("Ausfüllhilfe – nicht beim Steueramt einreichen", "Filing guide – do not submit to the tax office")
    brand = settings.get_brand_config()
    doc = SimpleDocTemplate(output, pagesize=A4, leftMargin=42, rightMargin=42,
                            topMargin=42, bottomMargin=42, title=title,
                            author=brand["company_legal_name"])
    header = ParagraphStyle("header", fontName="Helvetica-Bold", fontSize=17, leading=22, spaceAfter=12)
    heading = ParagraphStyle("heading", fontName="Helvetica-Bold", fontSize=12, leading=16, spaceBefore=12, spaceAfter=6, keepWithNext=True)
    body = ParagraphStyle("body", fontName="Helvetica", fontSize=10, leading=14, spaceAfter=4)
    amount_style = ParagraphStyle("amount", fontName="Helvetica-Bold", fontSize=15, leading=19, spaceAfter=3)
    note = ParagraphStyle("note", fontName="Helvetica", fontSize=8, leading=11, textColor=colors.HexColor("#555555"))
    def p(text, style=body):
        return Paragraph(escape(str(text)), style)

    story = [p(title, header), p(f"{brand['brand_name']} · {tax_return.canton_code} · {tax_return.tax_year} · {brand['company_legal_name']}"),
             p(t("1. Öffne ZHprivateTax oder die Steuersoftware deines Kantons.", "1. Open ZHprivateTax or your canton’s tax software.")),
             p(t("2. Übertrage die Beträge anhand der Ziffern. Prüfe die Belege.", "2. Transfer the amounts using the form numbers. Check your receipts.")),
             p(t("3. Reiche die Steuererklärung selbst dort ein.", "3. File the tax return yourself there."))]
    for page in sorted({row["page"] for row in guide["rows"]}):
        story.append(p(t(f"Hauptformular, Seite {page}", f"Main form, page {page}"), heading))
        for row in guide["rows"]:
            if row["page"] != page:
                continue
            label = row["form_label"] if de else row["en"]
            lines = [Paragraph(f"[ ] <b>{escape(('' if row['ziffer'].startswith('Seite ') else 'Ziffer ') + row['ziffer'] + ' · ' + label)}</b>", body)]
            if row.get("text"):
                lines.append(p(row["text"] if de else row.get("text_en", row["text"]), amount_style))
            for field, name in (("amount", ""), ("canton", t("Staatssteuer: ", "Cantonal: ")), ("federal", t("Bundessteuer: ", "Federal: "))):
                if field in row:
                    lines.append(p(f"{name}{row[field]}", amount_style))
            lines.append(p(f"{row['plain_label']} · Quelle: {row['source_label']}" if de else "Source: saved return", note))
            lines.append(Spacer(1, 9))
            story.append(KeepTogether(lines))
    if guide.get("signature_instruction"):
        story.append(p(t(guide["signature_instruction"], "Complete place, date and signature in the cantonal tax software."), note))
    story.append(p(t("Beleg-Checkliste", "Document checklist"), heading))
    receipt_check = rules_data_service.evaluate_receipts(tax_return, profile, documents or [], _mapping(getattr(calculation, "calculation_details", None)))
    for key in ("required_missing", "attached_ok"):
        for item in receipt_check[key]:
            story.append(p("[ ] " + (item["label"] if de else item.get("label_en") or item["label"])))
    story.append(p(t("Die verbindliche Veranlagung erfolgt durch das Steueramt.", "The tax authority determines the binding assessment."), note))
    doc.build(story)
    return output.getvalue()


def generate_tax_return_pdf(tax_return: Any, profile: Any, calculation: Any, lang: str = "de", documents=None) -> bytes:
    """Render the bilingual draft summary used to prepare a tax return."""
    from reportlab.lib import colors
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.styles import ParagraphStyle
    from reportlab.platypus import SimpleDocTemplate, Paragraph, Spacer, Table, TableStyle, PageBreak

    locale = "en" if str(lang or "de").strip().lower().startswith("en") else "de"
    guide = get_filing_guide(tax_return, profile, calculation)
    details = _mapping(getattr(calculation, "calculation_details", None))
    if guide["source"] and guide["rows"] and ("canton_deductions_list" in details and "federal_deductions_list" in details):
        return _render_filing_guide(tax_return, profile, calculation, locale, documents, guide)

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
    brand = settings.get_brand_config()
    brand_name = brand["brand_name"]
    provider_name = brand["company_legal_name"]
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
        rows = []
        for label, keys in fields:
            amount = _pick(data, *keys)
            if amount is not None:
                format_amount = _whole_chf if keys[0] in ("medical_expenses", "donations") else _chf
                rows.append((label, format_amount(amount, missing_lbl)))
        extras = data.get(extra_key, []) if extra_key else []
        for item in extras if isinstance(extras, list) else []:
            if isinstance(item, dict):
                rows.append((_text(item.get('description'), missing_lbl), _chf(item.get('amount'), missing_lbl)))
        return rows or [(empty_msg, missing_lbl)]

    story.extend([
        p(t('Ausfüllhilfe – nicht beim Steueramt einreichen', 'Filing guide – do not submit to the tax office'), 'title'),
        p(t(f'Steuerjahr {year}  /  Kanton {canton}  /  {municipality}', f'Tax year {year}  /  Canton {canton}  /  {municipality}')),
        Spacer(1, 8),
        p(
            t(
                f'Erstellt durch {brand_name} zu deiner Prüfung. Übertrage die Angaben in das Formular oder die Software des Kantons. Die Angaben aus der gespeicherten Berechnung sind Schätzwerte.',
                f'Prepared by {brand_name} for your review. Transfer the information to your canton’s form or software. Figures from the saved calculation are estimates.',
            ),
            'small',
        ),
    ])

    story.extend([
        p(t("1. Öffne ZHprivateTax oder die Steuersoftware deines Kantons.", "1. Open ZHprivateTax or your canton’s tax software.")),
        p(t("2. Übertrage die Beträge anhand der Ziffern und prüfe die Belege.", "2. Transfer the amounts using the form numbers and check your receipts.")),
        p(t("3. Reiche die Steuererklärung selbst in der kantonalen Software ein.", "3. File your return yourself in the cantonal software.")),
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

    guide = get_filing_guide(tax_return, profile, calculation)
    for page in sorted({item["page"] for item in guide["rows"]}):
        section(t(f'Übertrag ins Hauptformular, Seite {page}', f'Transfer to the main form, page {page}'))
        for item in guide["rows"]:
            if item["page"] != page:
                continue
            title = item["form_label"] if is_de else item[locale]
            story.append(Paragraph(f"[ ] <b>{escape(('' if item['ziffer'].startswith('Seite ') else 'Ziffer ') + item['ziffer'] + ' · ' + title)}</b>", styles["body"]))
            amounts = "   ".join(
                f"{label}{item[key]}" for key, label in (
                    ("amount", ""), ("canton", t("Kanton: ", "Canton: ")),
                    ("federal", t("Bund: ", "Federal: "))
                ) if key in item
            )
            story.append(p(amounts, "section"))
            if is_de:
                story.append(p(f"{item['plain_label']} · Quelle: {item['source_label']}", "small"))
            story.append(Spacer(1, 8))
    if guide["rows"]:
        story.append(p(t("Quelle: Kanton Zürich, Hauptformular 300.", "Source: Canton Zürich, main form 300."), "small"))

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
                (t('Nettolohn Person 1', 'Net salary, person 1'), ('net_salary', 'net_employment_income', 'employment_income')),
                (t('Nettolohn Person 2', 'Net salary, person 2'), ('employment_income_spouse', 'spouse_employment_income', 'salary_p2')),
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
    sec_source = wealth.get('securities') or wealth.get('securities_positions') or []
    securities = [item for item in sec_source if isinstance(item, dict)] if isinstance(sec_source, list) else []
    mirrored_sources = {str(item['source_document_id']) for item in securities
                        if item.get('asset_class') == 'bank_account' and item.get('source_document_id')}
    for acc in wealth.get('bank_accounts', []) if isinstance(wealth.get('bank_accounts'), list) else []:
        if isinstance(acc, dict) and str(acc.get('source_document_id')) not in mirrored_sources:
            lbl = ' / '.join(_text(acc[k], missing_lbl) for k in ('bank_name', 'iban') if acc.get(k)) or labels_map['bank_account']
            asset_rows.append((lbl, _whole_chf(_pick(acc, 'balance_chf', 'balance'), missing_lbl)))

    for security in securities:
        label_key = 'bank_account' if security.get('asset_class') == 'bank_account' else 'securities_account'
        label = ' / '.join(_text(security[k], missing_lbl) for k in ('name', 'broker_name', 'isin') if security.get(k)) or labels_map[label_key]
        amount = _pick(security, 'tax_value', 'val', 'value_chf', 'total_value_chf', 'value')
        format_amount = _whole_chf if label_key == 'bank_account' else _chf
        asset_rows.append((label, format_amount(amount, missing_lbl)))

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

    section(t('07  Einreichungshinweise', '07  Filing Information'))
    story.append(
        p(
            t(
                f'Dieses Dokument ist ein Deklarationsdossier und eine Berechnungshilfe zur Vorbereitung deiner Steuererklärung und stellt keine Veranlagung durch eine Steuerbehörde dar. '
                f'Für deine Steuererklärung verwende die amtlichen Formulare oder Software des Kantons {canton} ({portal_info[0]}). '
                f'Die verbindliche Veranlagung und Festsetzung der Steuerfaktoren erfolgt ausschliesslich durch die zuständige kantonale Steuerbehörde.',
                f'This document is a declaration dossier and preparation aid for your tax return; it is not an assessment issued by a tax authority. '
                f'To file, use the official forms or software provided by Canton {canton} ({portal_info[0]}). '
                f'Binding tax assessment and final tax factor determination rest exclusively with the competent cantonal tax authority.',
            )
        )
    )
    receipt_check = rules_data_service.evaluate_receipts(tax_return, profile, documents or [], details)
    for group, label in (
        ("required_missing", t("Pflichtbelege ergänzen", "Add required receipts")),
        ("attached_ok", t("Vorhandene Belege prüfen", "Check available receipts")),
        ("keep_only_items", t("Belege aufbewahren", "Keep these records")),
    ):
        if receipt_check[group]:
            section(label)
            for item in receipt_check[group]:
                story.append(p(item["label"] if is_de else item.get("label_en") or item["label"], "small"))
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
        canvas.drawString(42, A4[1] - 28, f'{provider_name} · {year} ({canton} / {municipality})')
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
        canvas.drawRightString(A4[0] - 42, 26, f"{datetime.now(timezone.utc):%Y-%m-%d} UTC  |  {t('Ausfüllhilfe', 'Filing guide')}")
        canvas.restoreState()

    doc.build(story, onFirstPage=page_frame, onLaterPages=page_frame)
    return output.getvalue()
