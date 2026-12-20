"""Child deductions under Zürich Wegleitung Ziffer 24.1, ZStB 34.1/34.2 and ESTV KS 30."""
from decimal import Decimal
from types import SimpleNamespace as NS
from xml.etree import ElementTree as ET

import pytest

from app.services.pdf_export_service import get_filing_guide
from app.services.tax_engine_service import TaxCalculationEngine, TaxRuleLoader, _adapt_profile
from app.services.xml_export_service import generate_ech_xml, validate_ech_xml


# name, status, custody, residence, higher income, equal contributions, received,
# paid, expected home share, external share, parent tariff
CASES = [
    ("married", "married", "sole", "me", True, False, 0, 0, 1, 0, True),
    ("sole", "single", "sole", "me", True, False, 0, 0, 1, 0, True),
    ("joint-received", "single", "joint", "me", False, False, 4000, 0, 1, 0, True),
    ("joint-home", "single", "joint", "me", False, False, 0, 0, .5, 0, True),
    ("joint-external", "single", "joint", "other", True, False, 0, 0, 0, .5, False),
    ("joint-paying", "single", "joint", "other", True, False, 0, 4000, 0, 0, False),
    ("other-custody", "single", "other", "other", True, False, 0, 0, 0, 0, False),
    ("alternating-higher", "single", "joint", "alt", True, False, 0, 0, .5, 0, True),
    ("alternating-lower", "single", "joint", "alt", False, False, 0, 0, .5, 0, False),
    ("equal-support-lower", "single", "joint", "alt", False, True, 0, 0, .5, 0, True),
    ("equal-support-higher", "single", "joint", "alt", True, True, 0, 0, .5, 0, False),
    ("cohabiting-higher", "single", "joint", "together", True, False, 0, 0, .5, 0, True),
    ("cohabiting-lower", "single", "joint", "together", False, False, 0, 0, .5, 0, False),
]


def build_profile(year, status, custody, residence, higher, equal, received, paid, children=None):
    personal = {
        "first_name": "Test", "last_name": "Muster", "ahv_number": "7561234567897",
        "date_of_birth": "1985-05-10", "civil_status": status, "confession": "none",
        "children": children if children is not None else [{"name": "Muster Kind", "birth_year": 2015}],
    }
    if status == "married":
        personal.update(spouse_first_name="Ada", spouse_last_name="Muster",
                        spouse_ahv_number="7569217076985", spouse_date_of_birth="1990-02-19")
    return NS(personal_data=personal, income_data={"net_salary": 90000, "child_alimony_received": received},
              deductions_data={"commute_mode": "foot", "meal_type": "none", "has_pillar2": True,
                               "health_insurance_premiums": 10000, "childcare_costs": 30000,
                               "custody_type": custody, "child_residence": residence,
                               "higher_earner": "me" if higher else "other",
                               "equal_child_support": equal, "kid_alimony_paid": paid},
              wealth_data={}, liabilities_data={})


def verify(year, profile, home, external, tariff, paid=0):
    tr = NS(id="child-test", tax_year=year, canton_code="ZH", municipality_code="223", municipality_name="Neftenbach")
    rules = TaxRuleLoader().load_from_files("ZH", "223", year)
    engine = TaxCalculationEngine()
    adapted = _adapt_profile(profile, tax_return=tr)
    shares, canton_tariff, federal_tariff, maintenance = engine._resolve_custody_flags(adapted)
    assert (canton_tariff, federal_tariff) == (tariff, tariff)
    assert maintenance == paid
    result = engine.calculate(profile, rules, _compute_savings=False)
    amounts = (9300 if year == 2025 else 9400, 6800)
    for level, limit, lines in zip(("canton", "federal"), amounts,
                                    (result.canton_deductions_list, result.federal_deductions_list)):
        item = next((line for line in lines if line["code"] == "child_deduction"), {})
        assert item.get("amount", 0) == (home + external) * limit
        assert item.get("home_amount", 0) == home * limit
        assert item.get("external_amount", 0) == external * limit
        assert next((line["amount"] for line in lines if line["code"] == "alimony_children_paid"), 0) == paid
        if profile.deductions_data["child_residence"] == "other":
            assert not any(line["code"] == "childcare_costs" for line in lines)
    calc = NS(calculation_details=result.model_dump(mode="json"), results=result.model_dump(mode="json"))
    rows = {row["number"]: row for row in get_filing_guide(tr, profile, calc)["rows"]}
    xml = generate_ech_xml(tr, profile, calc)
    valid, errors = validate_ech_xml(xml)
    assert valid, errors
    ns = {"e": "http://www.ech.ch/xmlns/eCH-0119/4"}
    root = ET.fromstring(xml)
    for child in profile.personal_data["children"]:
        if child.get("address"):
            assert child["address"] in xml
            assert any(child["address"] in row.get("text", "") for row in rows.values())
    for number, element, factor in (("370", "socialDeductionHomeChild", home), ("372", "socialDeductionExternalChild", external)):
        pair = root.find(".//e:" + element, ns)
        if not factor:
            assert number not in rows and pair is None
        else:
            assert [rows[number][level] for level in ("canton", "federal")] == [factor * limit for limit in amounts]
            assert [int(pair.findtext("e:" + key, namespaces=ns)) for key in ("cantonalTax", "federalTax")] == [factor * limit for limit in amounts]
    return result


@pytest.mark.parametrize("year", [2025, 2026])
@pytest.mark.parametrize("name,status,custody,residence,higher,equal,received,paid,home,external,tariff", CASES, ids=[c[0] for c in CASES])
def test_child_eligibility(year, name, status, custody, residence, higher, equal, received, paid, home, external, tariff):
    profile = build_profile(year, status, custody, residence, higher, equal, received, paid)
    result = verify(year, profile, home, external, tariff, paid)
    assert result.gross_income == 90000 + received


@pytest.mark.parametrize("year", [2025, 2026])
@pytest.mark.parametrize("education,support,residence,home,external,tariff", [
    (True, True, "me", 1, 0, True),
    (True, True, "other", 0, 1, False),
    (False, True, "me", 0, 0, False),
    (True, False, "me", 0, 0, False),
    (None, None, "me", 0, 0, False),
])
def test_adult_first_education(year, education, support, residence, home, external, tariff):
    children = [{"name": "Muster Kind", "birth_year": year - 18, "residence": residence,
                 "initial_education": education, "main_support": support}]
    profile = build_profile(year, "single", "joint", residence, True, False, 0, 0, children)
    result = verify(year, profile, home, external, tariff)
    assert not any(line["code"] == "childcare_costs" for line in result.canton_deductions_list)


@pytest.mark.parametrize("year", [2025, 2026])
def test_household_and_external_children_transfer_separately(year):
    children = [{"name": "Kind Eins", "birth_year": 2015, "residence": "me"},
                {"name": "Kind Zwei", "birth_year": 2013, "residence": "other", "address": "Teststrasse 2, 8400 Winterthur"}]
    profile = build_profile(year, "single", "joint", "me", True, False, 0, 0, children)
    verify(year, profile, .5, .5, True)


@pytest.mark.parametrize("year", [2025, 2026])
def test_turning_18_maintenance_transition(year):
    children = [{"name": "Muster Kind", "birth_year": year - 18, "residence": "other",
                 "initial_education": True, "main_support": True}]
    profile = build_profile(year, "single", "joint", "other", True, False, 0, 4500, children)
    verify(year, profile, 0, 1, False, 4500)
    children[0]["residence"] = "me"
    profile = build_profile(year, "single", "joint", "me", True, False, 4500, 0, children)
    verify(year, profile, 0, 0, False)
