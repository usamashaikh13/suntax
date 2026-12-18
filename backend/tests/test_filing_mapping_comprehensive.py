"""Exercise every client mapping with explicit synthetic profile values."""
from types import SimpleNamespace as NS
import xml.etree.ElementTree as ET

import fitz
import pytest

from app.services.filing_mapping_service import get_form_mapping
from app.services.pdf_export_service import generate_tax_return_pdf, get_filing_guide
from app.services.tax_engine_service import TaxCalculationEngine, TaxRuleLoader
from app.services.xml_export_service import generate_ech_xml, validate_ech_xml

NS_XML = {"e": "http://www.ech.ch/xmlns/eCH-0119/4"}


def fixture(year, family=True):
    tr = NS(id=f"mapping-{year}-{family}", canton_code="ZH", municipality_code="223",
            municipality_name="Neftenbach", tax_year=year)
    profile = NS(
        personal_data={"first_name": "Test", "last_name": "Muster", "ahv_number": "7561234567897",
                       "date_of_birth": "1985-05-10", "address_street": "Teststrasse 1",
                       "address_zip": "8413", "address_city": "Neftenbach",
                       "civil_status": "married" if family else "single",
                       "spouse_first_name": "Ada", "spouse_last_name": "Muster",
                       "spouse_ahv_number": "7569217076985", "spouse_date_of_birth": "1987-06-20",
                       "children_count": 1, "children": [{"first_name": "Alex", "last_name": "Muster", "birth_year": 2015, "school_or_company": "Testschule", "education_end": "2028-06-30", "alimony_other_person": True}],
                       "supported_persons": [{"first_name": "Eva", "last_name": "Test", "birth_year": 1960,
                                              "address": "Teststrasse 2, 8413 Neftenbach", "support_amount": 8000}]},
        income_data={"net_salary": 95000, "employment_income_spouse": 45000 if family else 0,
                     "side_job_income": 5000, "ahv_pension": 1000, "pk_pension": 2000,
                     "other_pension_2": 300, "unemployment_income": 1500,
                     "daily_allowances": 800, "alimony_received": 1000, "child_alimony_received": 2000,
                     "other_income_items": [{"description": "Honorar", "amount": 400}],
                     "qualified_participations_income": 200, "capital_payments": 9000,
                     **({"side_job_income_spouse": 1000, "ahv_pension_spouse": 500,
                         "pk_pension_spouse": 600, "other_pension_2_spouse": 100,
                         "unemployment_income_spouse": 300, "daily_allowances_spouse": 100} if family else {})},
        deductions_data={"has_pillar2": True, "spouse_works": "yes" if family else "no",
                         "spouse_work": {"has_pillar2": True, "commute_mode": "foot"},
                         "pillar3a_contributions": 8000, "pillar3a_spouse": 3000 if family else 0,
                         "pension_buyin": 1000, "health_insurance_premiums": 5500,
                         "education_expenses": 1000, "childcare_costs": 1500,
                         "depot_fees": 100, "handicap_costs": 200, "alimony_paid": 1000,
                         "kid_alimony_paid": 0 if family else 1500,
                         "child_residence": "me" if family else "other",
                         "medical_expenses": 25000, "donations": 500, "support_expenses": 8000,
                         "num_supported_persons": 1, "debt_interest": 100, "commute_mode": "foot"},
        wealth_data={"securities": [{"name": "Testkonto", "tax_value": 10000,
                                     "gross_revenue_without_tax": 1000}],
                     "cash_value": 200000, "gold_value": 500, "life_insurance_value": 10000,
                     "vehicles": [{"description": "Testauto", "value": 12000}],
                     "other_assets": [{"description": "Testvermögen", "value": 1000}],
                     "inheritance_gift_received": 10000},
        liabilities_data={"other_liabilities": 2000},
    )
    rules = TaxRuleLoader().load_from_files("ZH", "223", year)
    result = TaxCalculationEngine().calculate(profile, rules)
    calc = NS(calculation_details=result.model_dump(mode="json"), results=result.model_dump(mode="json"))
    return tr, profile, calc


@pytest.mark.parametrize("year", [2025, 2026])
def test_every_mapping_field_guide_and_xml(year):
    mapping = get_form_mapping("ZH", year)
    covered = set()
    for family in (True, False):
        tr, profile, calc = fixture(year, family)
        guide = get_filing_guide(tr, profile, calc)
        rows = guide["rows"]
        covered.update(row["mapping_key"] for row in rows)
        data = generate_ech_xml(tr, profile, calc)
        valid, errors = validate_ech_xml(data)
        assert valid, errors
        root = ET.fromstring(data)
        by_number = {r["number"]: r for r in rows}
        # Compare the actual form fields (including both tax authorities)
        # with the matching XML leaves. Never count a path lookup by itself.
        expected = {
            "100": ("revenue/employedMainRevenue/partner1Amount", "amount"),
            "102": ("revenue/employedSidelineRevenue/partner1Amount", "amount"),
            "130": ("revenue/insuranceAHVIV100Amount/partner1Amount", "amount"),
            "134": ("revenue/pension1Partner1/amountFinal", "amount"),
            "135": ("revenue/pension2FPartner1/amountFinal", "amount"),
            "140": ("revenue/unemploymentInsurance/partner1Amount", "amount"),
            "142": ("revenue/childAllowances/partner1Amount", "amount"),
            "150": ("revenue/securitiesRevenue/cantonalTax", "amount"),
            "151": ("revenue/securitiesRevenueQualified", "amount"),
            "160": ("revenue/restRevenueAlimony", "amount"),
            "161": ("revenue/restRevenueAlimonyChild", "amount"),
            "163": ("revenue/restRevenueFreeTextAmount", "amount"),
            "199": ("revenue/totalAmountRevenue/cantonalTax", "amount"),
            "262": ("deduction/provision3aPartner1Effective", "amount"),
            "400": ("asset/movablePropertySecuritiesAndAssets/fiscalValue", "amount"),
            "404": ("asset/movablePropertyCashValue/fiscalValue", "amount"),
            "406": ("asset/moveablePropertyLifeInsurancesTotal", "amount"),
            "412": ("asset/movablePropertyVehicle/fiscalValue", "amount"),
            "416": ("asset/movablePropertyFreeTextAmount/fiscalValue", "amount"),
            "460": ("asset/totalAmountAssets/fiscalValue", "amount"),
            "470": ("asset/totalAmountLiabilities/fiscalValue", "amount"),
            "490": ("asset/totalAmountFiscalAssets/fiscalValue", "amount"),
            "510": ("benefit/paymentAmountTotal", "amount"),
            "516": ("benefit/restBenefitPaymentReceived/amount", "amount"),
        }
        for code, element in {
            "220": "deduction/jobExpensesPartner1", "250": "deduction/amountLiabilitiesInterest",
            "254": "deduction/paymentAlimony", "255": "deduction/paymentAlimonyChild",
            "260": "deduction/provision3aPartner1Deduction", "270": "deduction/insuranceAndInterest",
            "280": "deduction/furtherDeductionProvision", "292": "deduction/furtherDeductionJobOrientedFurtherEducationCost",
            "283": "deduction/furtherDeductionFinancialManagement", "3160": "deduction/furtherDeductionHandicap",
            "376": "deduction/furtherDeductionNonparentalSuperVision", "290": "deduction/employmentBothPartner",
            "299": "deduction/totalAmountDeduction", "310": "revenueCalculation/netIncome",
            "320": "revenueCalculation/deductionDiseaseAndAccident", "324": "revenueCalculation/deductionCharity",
            "350": "revenueCalculation/adjustedNetIncome", "370": "revenueCalculation/socialDeductionHomeChild",
            "374": "revenueCalculation/socialDeductionSupportedPerson", "390": "revenueCalculation/totalAmountFiscalRevenue",
        }.items():
            if code in by_number:
                for level, tag in (("canton", "cantonalTax"), ("federal", "federalTax")):
                    if level in by_number[code]:
                        xpath = ".//e:mainForm/" + "/".join("e:"+part for part in (element+"/"+tag).split("/"))
                        assert int(root.findtext(xpath, namespaces=NS_XML)) == by_number[code][level], code
        if family:
            expected.update({"101": ("revenue/employedMainRevenue/partner2Amount", "amount"),
                             "103": ("revenue/employedSidelineRevenue/partner2Amount", "amount"),
                             "131": ("revenue/insuranceAHVIV100Amount/partner2Amount", "amount"),
                             "136": ("revenue/pension1Partner2/amountFinal", "amount"),
                             "137": ("revenue/pension2FPartner2/amountFinal", "amount"),
                             "141": ("revenue/unemploymentInsurance/partner2Amount", "amount"),
                             "143": ("revenue/childAllowances/partner2Amount", "amount"),
                             "263": ("deduction/provision3aPartner2Effective", "amount")})
        for code,(element,level) in expected.items():
            if code in by_number:
                xpath = ".//e:mainForm/" + "/".join("e:"+part for part in element.split("/"))
                assert int(root.findtext(xpath, namespaces=NS_XML)) == by_number[code][level], code
        assert root.findtext(".//e:disabledPersonSupport/e:supportAmount", namespaces=NS_XML) == "8000"
        assert root.findtext(".//e:childData/e:schoolOrCompany", namespaces=NS_XML) == "Testschule"
        assert root.findtext(".//e:childData/e:correctTo", namespaces=NS_XML) == "2028-06-30"
        assert root.findtext(".//e:childData/e:alimonyOtherPerson", namespaces=NS_XML) == "true"
        assert root.findtext(".//e:personDataPartner1/e:paymentPension", namespaces=NS_XML) == "true"
        assert guide["signature_instruction"]
        with fitz.open(stream=generate_tax_return_pdf(tr, profile, calc), filetype="pdf") as pdf:
            text = " ".join(page.get_text() for page in pdf)
            assert "Unterschrift" in text
            for row in rows:
                for k in ("amount", "canton", "federal"):
                    if k in row:
                        assert str(row[k]) in text, row
    assert set(mapping) - covered == {"signature"}
