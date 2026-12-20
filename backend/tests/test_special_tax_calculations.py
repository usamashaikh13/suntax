"""ZH private participation and capital-payment tax regression tests.

Benchmark values captured from the public ZH tax calculator (BENEFIT_PAYMENTS
and BENEFIT_PAYMENTS_FEDERAL) for synthetic Neftenbach returns.
"""
from decimal import Decimal
from types import SimpleNamespace as NS
import xml.etree.ElementTree as ET

import pytest

from app.services.tax_engine_service import TaxCalculationEngine, TaxProfile, TaxRuleLoader, MaritalStatus
from app.services.pdf_export_service import get_filing_guide
from app.services.rules_data_service import rules_data_service
from app.services.xml_export_service import generate_ech_xml, validate_ech_xml


BENCHMARKS = [
    (2025, 100000, False, 'none', '', ('1960.00', '2040.00', '0.00', '537.60')),
    (2026, 9000, False, 'none', '', ('171.00', '176.40', '0.00', '0.00')),
    (2025, 50000, False, 'reformed', '', ('980.00', '1020.00', '100.00', '80.15')),
    (2026, 100000, True, 'none', 'none', ('1900.00', '1960.00', '0.00', '363.20')),
    (2025, 1200000, True, 'reformed', 'catholic', ('38584.55', '40159.45', '4527.80', '27600.00')),
    (2026, 850001, False, 'none', '', ('29045.30', '29962.50', '0.00', '19550.00')),
    (2025, 30000, False, 'none', '', ('588.00', '612.00', '0.00', '22.75')),
    (2026, 30099, False, 'none', '', ('570.00', '588.00', '0.00', '22.75')),
    (2026, 2800000, False, 'reformed', '', ('191254.00', '197293.60', '20132.00', '64400.00')),
    (2025, 851399, False, 'none', '', ('30267.30', '31502.70', '0.00', '19579.90')),
    (2026, 851999, False, 'none', '', ('29109.90', '30029.15', '0.00', '19593.70')),
    (2025, 1234567, False, 'none', '', ('56799.80', '59118.20', '0.00', '28393.50')),
    (2026, 100000, True, 'reformed', 'none', ('1900.00', '1960.00', '100.00', '363.20')),
    (2025, 99, False, 'none', '', ('0.00', '0.00', '0.00', '0.00')),
    (2026, 101, False, 'none', '', ('0.00', '0.00', '0.00', '0.00')),
    (2025, 200, False, 'none', '', ('0.00', '0.00', '0.00', '0.00')),
    (2025, 500, False, 'none', '', ('0.00', '0.00', '0.00', '0.00')),
    (2025, 1000, False, 'none', '', ('0.00', '0.00', '0.00', '0.00')),
    (2025, 1900, False, 'none', '', ('0.00', '0.00', '0.00', '0.00')),
    (2025, 2000, False, 'none', '', ('39.20', '40.80', '0.00', '0.00')),
    (2026, 3000, False, 'none', '', ('57.00', '58.80', '0.00', '0.00')),
]


@pytest.mark.parametrize("year,amount,married,confession,spouse_confession,expected", BENCHMARKS)
def test_capital_payment_official_calculator(year, amount, married, confession, spouse_confession, expected):
    rules = TaxRuleLoader().load_from_files("ZH", "223", year)
    profile = TaxProfile(tax_return_id="synthetic", tax_year=year, canton_code="ZH", municipality_code="223",
                         marital_status=MaritalStatus.MARRIED if married else MaritalStatus.SINGLE,
                         capital_payments=Decimal(amount), confession=confession, spouse_confession=spouse_confession,
                         is_church_member=confession in ("reformed", "catholic", "christ_catholic"))
    engine = TaxCalculationEngine()
    result = engine.calculate(profile, rules, _compute_savings=False)
    actual = (result.capital_tax_canton, result.capital_tax_municipal, result.capital_tax_church, result.capital_tax_federal)
    assert actual == tuple(Decimal(v) for v in expected)
    base = engine.calculate(TaxProfile(**{**profile.__dict__, "capital_payments": Decimal(0)}), rules, _compute_savings=False)
    assert result.gross_income == base.gross_income
    assert result.canton_taxable_income == base.canton_taxable_income
    assert result.federal_taxable_income == base.federal_taxable_income
    assert result.capital_tax_total == sum(actual)
    assert result.total_tax == base.total_tax + result.capital_tax_total


@pytest.mark.parametrize("year", [2025, 2026])
def test_qualified_participation_reduction_and_export(year):
    tr = NS(id="qualified", tax_year=year, canton_code="ZH", municipality_code="223", municipality_name="Neftenbach")
    profile = NS(personal_data={"first_name":"Test", "last_name":"Muster", "ahv_number":"7561234567897",
                               "date_of_birth":"1985-05-10", "civil_status":"single", "confession":"none"},
                 income_data={"net_salary":100000, "qualified_participations_income":10000, "capital_payments":100000},
                 deductions_data={"has_pillar2":True, "commute_mode":"foot", "meal_type":"none"},
                 wealth_data={"securities":[{"name":"Synthetic Q", "tax_value":100000, "gross_revenue_without_tax":10000}]},
                 liabilities_data={})
    rules = TaxRuleLoader().load_from_files("ZH","223",year)
    engine = TaxCalculationEngine()
    result = engine.calculate(profile, rules, _compute_savings=False)
    assert result.gross_income == Decimal(110000)
    assert result.capital_tax_total > 0
    assert not result.is_estimate_only
    assert not any(n["code"] in ("qualified_participations_review", "capital_payments_review") for n in result.deduction_notices)
    calc = NS(calculation_details=result.model_dump(mode="json"), results=result.model_dump(mode="json"))
    missing = rules_data_service.evaluate_receipts(tr, profile, [], calc.calculation_details)["required_missing"]
    assert {"qualified_participation", "capital"} <= {item["key"] for item in missing}
    documents = [NS(document_type=category, processing_status="completed")
                 for category in ("qualified_participation_form", "capital_payment_certificate")]
    attached = rules_data_service.evaluate_receipts(tr, profile, documents, calc.calculation_details)["attached_ok"]
    assert {"qualified_participation", "capital"} <= {item["key"] for item in attached}
    rows = {r["number"]:r for r in get_filing_guide(tr,profile,calc)["rows"]}
    assert (rows["284"]["canton"],rows["284"]["federal"]) == (5000,3000)
    assert rows["150"]["amount"] == rows["151"]["amount"] == 10000
    assert rows["510"]["amount"] == 100000
    xml = generate_ech_xml(tr,profile,calc)
    assert validate_ech_xml(xml)[0]
    ns = {"e":"http://www.ech.ch/xmlns/eCH-0119/4"}
    root = ET.fromstring(xml)
    for path in ("deduction/furtherDeductionFreeTextAmount", "qualifiedInvestmentsPrivate/deductionPartialTaxation"):
        prefix = ".//" + "/".join("e:"+part for part in path.split("/"))
        assert root.findtext(prefix+"/e:cantonalTax", namespaces=ns) == "5000"
        assert root.findtext(prefix+"/e:federalTax", namespaces=ns) == "3000"
    assert root.findtext(".//e:qualifiedInvestmentsPrivate/e:totalGrossRevenuePrivate", namespaces=ns) == "10000"
    profile.income_data["qualified_participations_income"] = 0
    base = engine.calculate(profile,rules,_compute_savings=False)
    assert result.gross_income == base.gross_income
    assert base.canton_taxable_income - result.canton_taxable_income == Decimal(5000)
    assert base.federal_taxable_income - result.federal_taxable_income == Decimal(3000)
    assert result.capital_tax_total == base.capital_tax_total
    profile.income_data["qualified_participations_income"] = 10001
    with pytest.raises(ValueError,match="Wertschriftenertrag"):
        engine.calculate(profile,rules,_compute_savings=False)
