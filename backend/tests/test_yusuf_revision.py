"""Regression checks for the Zürich staging review and eCH-0119 export."""
from decimal import Decimal
from types import SimpleNamespace as NS
from uuid import uuid4
from xml.etree import ElementTree as ET

import fitz
import pytest

from app.models.document import Document
from app.models.tax_return import TaxReturn
from app.schemas.tax_profile import IncomeData
from app.services.pdf_export_service import generate_tax_return_pdf, get_filing_guide
from app.services.tax_engine_service import MaritalStatus, TaxCalculationEngine, TaxProfile, TaxRuleLoader
from app.services.xml_export_service import generate_ech_xml, validate_ech_xml
from tests.test_filing_mapping_comprehensive import fixture


@pytest.mark.parametrize("year,income,married,simple", [
    (2025, 116000, False, 7716), (2026, 68000, False, 3373), (2026, 73700, True, 2864),
])
def test_simple_state_tax(year, income, married, simple):
    rules = TaxRuleLoader().load_from_files("ZH", "223", year)
    profile = TaxProfile(tax_return_id="sample", tax_year=year, canton_code="ZH", municipality_code="223",
                         marital_status=MaritalStatus.MARRIED if married else MaritalStatus.SINGLE,
                         other_income=Decimal(income), other_assets=Decimal(300000), meal_type="none")
    result = TaxCalculationEngine().calculate(profile, rules, _compute_savings=False)
    lines = {line.rule_key: line.amount for line in result.breakdown}
    assert lines["simple_state_tax"] == simple
    if year == 2025:
        assert lines["wealth_tax_simple"] == 109
        assert result.cantonal_income_tax == Decimal("7561.70")


def test_whole_francs():
    assert IncomeData(net_salary=5000.55).net_salary == 5000
    rules = TaxRuleLoader().load_from_files("ZH", "223", 2025)
    profile = TaxProfile(tax_return_id="sample", tax_year=2025, canton_code="ZH", municipality_code="223",
                         marital_status=MaritalStatus.SINGLE, meal_type="none", other_income=Decimal(145042),
                         donations=Decimal(30000))
    engine = TaxCalculationEngine()
    result = engine.calculate(profile, rules, _compute_savings=False)
    assert result.deductions_applied.donations == 29008
    profile.donations = Decimal(0)
    profile.other_income = Decimal(45650)
    profile.medical_expenses_paid = Decimal(4000)
    result = engine.calculate(profile, rules, _compute_savings=False)
    assert result.deductions_applied.medical_expenses == 1717


def test_family_xml_and_guide():
    tr, profile, calc = fixture(2025)
    rows = {r["number"]: r for r in get_filing_guide(tr, profile, calc)["rows"]}
    xml = generate_ech_xml(tr, profile, calc)
    assert validate_ech_xml(xml)[0]
    assert "ESTV /" not in xml
    root = ET.fromstring(xml)
    ns = {"e": "http://www.ech.ch/xmlns/eCH-0119/4"}
    assert root.tag == "{http://www.ech.ch/xmlns/eCH-0119/4}message"
    assert root.findtext("e:header/e:transactionDate", namespaces=ns)
    for level, tag in (("canton", "cantonalTax"), ("federal", "federalTax")):
        def amount(path):
            return int(root.findtext(".//" + "/".join("e:" + part for part in path.split("/")) + "/e:" + tag, namespaces=ns))
        assert amount("jobExpensePartner2/sidelineFlatrate") == 800
        assert amount("jobExpensePartner2/totalAmountJobExpenses") == amount("jobExpensesPartner2") == rows["240"][level]
        net = amount("netIncome")
        medical = amount("deductionDiseaseAndAccident")
        assert medical == int(25000 - Decimal(net) * Decimal("0.05"))
        assert amount("adjustedNetIncome") == rows["350"][level] == net - medical - 500
    with fitz.open(stream=generate_tax_return_pdf(tr, profile, calc), filetype="pdf") as pdf:
        text = "\n".join(page.get_text() for page in pdf)
        assert "Seite 1" in text and "Ziffer Seite 1" not in text


@pytest.mark.asyncio
async def test_unassigned_document_transfer(auth_client, db_session, test_user):
    tr = TaxReturn(id=str(uuid4()), user_id=str(test_user.id), canton_code="ZH", municipality_code="223",
                   tax_year=2025, status="draft")
    doc = Document(id=str(uuid4()), user_id=str(test_user.id), original_filename="salary.pdf",
                   storage_key="test/lohn.pdf", mime_type="application/pdf", file_size_bytes=1000,
                   document_type="salary_certificate", processing_status="needs_review",
                   extracted_data={"tax_year": 2028, "net_salary": 62055,
                                   "_reviews": {"net_salary": {"value": 62055, "status": "approved"}}})
    db_session.add_all([tr, doc])
    await db_session.commit()
    url = f"/api/v1/documents/{doc.id}"
    target = {"tax_return_id": tr.id}
    assert (await auth_client.post(url + "/apply")).status_code == 400
    assert (await auth_client.post(url + "/apply", params={"tax_return_id": str(uuid4())})).status_code == 404
    mismatch = await auth_client.post(url + "/apply", params=target)
    assert mismatch.status_code == 422 and "2028" in mismatch.json()["detail"]
    assert (await auth_client.put(url + "/review", json={"fields": {"tax_year": 2025}, "field_statuses": {"tax_year": "edited"}})).status_code == 200
    result = await auth_client.post(url + "/apply", params=target)
    assert result.status_code == 200 and "net_salary" in result.json()["applied_fields"]
    assert (await auth_client.get(url)).json()["tax_return_id"] == tr.id
    profile = await auth_client.get(f"/api/v1/tax-returns/{tr.id}/profile")
    assert profile.json()["income_data"]["net_salary"] == 62055
