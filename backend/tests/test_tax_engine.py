"""
Tax engine unit tests – all calculations are deterministic and
tested without any external services or LLM calls.
"""
import pytest
from decimal import Decimal
from pathlib import Path
import json

# We test the engine in isolation – mock the DB rule loader
from app.services.tax_engine_service import TaxCalculationEngine, TaxRuleLoader, TaxRuleNotFoundError, _adapt_profile


def _load_ruleset(canton: str, year: int):
    """Load real rule files for engine testing."""
    loader = TaxRuleLoader()
    return loader.load(canton_code=canton, municipality_code=None, tax_year=year)


@pytest.fixture
def zh_rules_2025():
    return _load_ruleset("ZH", 2025)


@pytest.fixture
def zg_rules_2025():
    return _load_ruleset("ZG", 2025)


class TestFederalTaxSingle:
    """Test federal income tax calculation for single taxpayers."""

    def test_zero_income(self, zh_rules_2025):
        from app.services.tax_engine_service import TaxCalculationEngine
        engine = TaxCalculationEngine(zh_rules_2025)
        tax = engine._compute_federal_income_tax(Decimal("0"), marital_status="single")
        assert tax == Decimal("0")

    def test_below_threshold(self, zh_rules_2025):
        engine = TaxCalculationEngine(zh_rules_2025)
        # Official ESTV 2025 DBG Art. 36: 0 tax up to 15,200 CHF
        tax = engine._compute_federal_income_tax(Decimal("15000"), marital_status="single")
        assert tax == Decimal("0")

    def test_first_bracket(self, zh_rules_2025):
        engine = TaxCalculationEngine(zh_rules_2025)
        # In first bracket 15,200–33,200 at 0.77%: (25,000 - 15,200) * 0.0077 = 75.46 -> 75.45 (5 Rappen floor)
        tax = engine._compute_federal_income_tax(Decimal("25000"), marital_status="single")
        assert tax == Decimal("75.45")

    def test_married_different_from_single(self, zh_rules_2025):
        engine = TaxCalculationEngine(zh_rules_2025)
        single_tax = engine._compute_federal_income_tax(Decimal("80000"), marital_status="single")
        married_tax = engine._compute_federal_income_tax(Decimal("80000"), marital_status="married")
        assert married_tax < single_tax  # Married always lower at same income


class TestCantonalTaxZH:
    """Test Zürich cantonal and municipal tax."""

    def test_cantonal_zero_income(self, zh_rules_2025):
        engine = TaxCalculationEngine(zh_rules_2025)
        tax = engine._compute_cantonal_income_tax(Decimal("0"))
        assert tax == Decimal("0")

    def test_municipal_multiplier_applied(self, zh_rules_2025):
        """Municipal tax = cantonal_tax * multiplier/100"""
        engine = TaxCalculationEngine(zh_rules_2025)
        cantonal = engine._compute_cantonal_income_tax(Decimal("60000"))
        municipal = engine._compute_municipal_tax(cantonal, municipality_code="261")  # Zürich multiplier 119
        expected = cantonal * Decimal("119") / Decimal("100")
        assert municipal == pytest.approx(float(expected), rel=0.001)

    def test_low_tax_municipality(self, zh_rules_2025):
        """Kilchberg (BFS 135, 72%) < Zürich (BFS 261, 119%) for same income."""
        engine = TaxCalculationEngine(zh_rules_2025)
        cantonal = engine._compute_cantonal_income_tax(Decimal("100000"))
        zürich_muni = engine._compute_municipal_tax(cantonal, municipality_code="261")    # 119
        kilchberg_muni = engine._compute_municipal_tax(cantonal, municipality_code="135") # 72
        assert kilchberg_muni < zürich_muni


class TestDeductionLimits:
    """Test that deduction caps are correctly applied."""

    def test_pillar3a_capped(self, zh_rules_2025):
        engine = TaxCalculationEngine(zh_rules_2025)
        # 10,000 CHF contribution but max is 7,258
        capped = engine._apply_pillar3a_deduction(
            contribution=Decimal("10000"),
            marital_status="single",
            is_self_employed=False,
        )
        assert capped == Decimal("7258")

    def test_pillar3a_self_employed_higher_limit(self, zh_rules_2025):
        engine = TaxCalculationEngine(zh_rules_2025)
        capped = engine._apply_pillar3a_deduction(
            contribution=Decimal("40000"),
            marital_status="single",
            is_self_employed=True,
        )
        assert capped == Decimal("36288")

    def test_commuting_capped_at_canton_limit(self, zh_rules_2025):
        engine = TaxCalculationEngine(zh_rules_2025)
        # Official StG ZH § 26 Abs. 1 lit. a commuting cap is 5'200
        capped = engine._apply_commuting_deduction(actual=Decimal("8000"))
        assert capped == Decimal("5200")

    def test_donation_percentage_cap(self, zh_rules_2025):
        engine = TaxCalculationEngine(zh_rules_2025)
        # Income 100,000 CHF, donation 30,000 CHF → capped at 20%
        capped = engine._apply_donation_deduction(
            donation=Decimal("30000"),
            taxable_income=Decimal("100000"),
        )
        assert capped == Decimal("20000")

    def test_donation_minimum(self, zh_rules_2025):
        engine = TaxCalculationEngine(zh_rules_2025)
        # Donation below minimum (100 CHF) → 0
        capped = engine._apply_donation_deduction(
            donation=Decimal("50"),
            taxable_income=Decimal("100000"),
        )
        assert capped == Decimal("0")


class TestFullCalculation:
    """Integration-style tests for the complete calculation pipeline."""

    def test_single_taxpayer_zh_basic(self, zh_rules_2025):
        """Basic single taxpayer in Zürich."""
        engine = TaxCalculationEngine(zh_rules_2025)

        class FakeProfile:
            personal_data = {"marital_status": "single", "name": "Test Taxpayer"}
            income = {"total_employment_income": 80000, "bank_interest": 500, "dividends": 0}
            wealth = {"bank_accounts": [{"balance": 50000, "currency": "CHF"}]}
            deductions = {"pillar3a_total": 7258, "mortgage_interest": 0, "donations_total": 0}
            liabilities = {"total_mortgage_debt": 0}
            securities = []
            real_estate = []

        class FakeTaxReturn:
            canton_code = "ZH"
            municipality_code = "261"
            municipality_name = "Zürich"
            tax_year = 2025

        result = engine.calculate(FakeProfile(), FakeTaxReturn())

        assert result.results_dict["total_tax"] > 0
        assert result.results_dict["taxable_income"] < 80000  # deductions applied
        assert result.results_dict["federal_income_tax"] > 0
        assert result.results_dict["cantonal_income_tax"] > 0
        assert result.results_dict["municipal_income_tax"] > 0
        assert len(result.breakdown_list) > 0


class TestStagingRegressionFixes:
    """Regression coverage for customer-reported calculation defects."""

    def test_net_salary_box_11_overrides_gross_salary(self, zh_rules_2025):
        class Profile:
            personal_data = {}
            income_data = {"gross_salary": 85000, "net_salary": 74200}
            wealth_data = {}
            deductions_data = {}
            liabilities_data = {}
            securities = []
            real_estate = []

        class Return:
            id = "test"
            canton_code = "ZH"
            municipality_code = "261"
            tax_year = 2025

        adapted = _adapt_profile(Profile(), zh_rules_2025, Return())
        assert adapted.gross_employment_income == Decimal("74200")
        assert adapted.net_salary == Decimal("74200")

    def test_taxable_income_is_rounded_down_to_full_hundreds(self, zh_rules_2025):
        engine = TaxCalculationEngine(zh_rules_2025)

        class Profile:
            personal_data = {"marital_status": "single"}
            income_data = {"net_salary": 74299}
            wealth_data = {}
            deductions_data = {"pillar3a_total": 0}
            liabilities_data = {}
            securities = []
            real_estate = []

        class Return:
            id = "test"
            canton_code = "ZH"
            municipality_code = "261"
            tax_year = 2025

        result = engine.calculate(Profile(), Return())
        assert result.canton_taxable_income % Decimal("100") == Decimal("0")
        assert result.federal_taxable_income % Decimal("100") == Decimal("0")

    def test_negative_income_clamped_to_zero(self, zh_rules_2025):
        """When deductions > income, taxable income is 0, not negative."""
        engine = TaxCalculationEngine(zh_rules_2025)

        class FakeProfile:
            personal_data = {"marital_status": "single"}
            income = {"total_employment_income": 5000}
            wealth = {"bank_accounts": []}
            deductions = {"pillar3a_total": 7258}  # More than income
            liabilities = {"total_mortgage_debt": 0}
            securities = []
            real_estate = []

        class FakeTaxReturn:
            canton_code = "ZH"
            municipality_code = "261"
            municipality_name = "Zürich"
            tax_year = 2025

        result = engine.calculate(FakeProfile(), FakeTaxReturn())
        assert result.results_dict["taxable_income"] >= 0

    def test_married_lower_federal_tax(self, zh_rules_2025):
        """Married taxpayer pays less federal tax than single at same income."""
        engine = TaxCalculationEngine(zh_rules_2025)

        class SingleProfile:
            personal_data = {"marital_status": "single"}
            income = {"total_employment_income": 150000}
            wealth = {"bank_accounts": []}
            deductions = {}
            liabilities = {"total_mortgage_debt": 0}
            securities = []
            real_estate = []

        class MarriedProfile:
            personal_data = {"marital_status": "married"}
            income = {"total_employment_income": 150000}
            wealth = {"bank_accounts": []}
            deductions = {}
            liabilities = {"total_mortgage_debt": 0}
            securities = []
            real_estate = []

        class TR:
            canton_code = "ZH"
            municipality_code = "261"
            municipality_name = "Zürich"
            tax_year = 2025

        single_result = engine.calculate(SingleProfile(), TR())
        married_result = engine.calculate(MarriedProfile(), TR())

        assert married_result.results_dict["federal_income_tax"] < single_result.results_dict["federal_income_tax"]

    def test_zug_lower_than_zurich(self, zh_rules_2025, zg_rules_2025):
        """Same income in Zug is taxed less than in Zürich."""
        class Profile:
            personal_data = {"marital_status": "single"}
            income = {"total_employment_income": 120000}
            wealth = {"bank_accounts": []}
            deductions = {"pillar3a_total": 7258}
            liabilities = {"total_mortgage_debt": 0}
            securities = []
            real_estate = []

        class ZH_TR:
            canton_code = "ZH"
            municipality_code = "261"
            municipality_name = "Zürich"
            tax_year = 2025

        class ZG_TR:
            canton_code = "ZG"
            municipality_code = "1701"
            municipality_name = "Zug"
            tax_year = 2025

        zh_result = TaxCalculationEngine(zh_rules_2025).calculate(Profile(), ZH_TR())
        zg_result = TaxCalculationEngine(zg_rules_2025).calculate(Profile(), ZG_TR())

        # Zug is famously lower-tax than Zürich
        assert zg_result.results_dict["total_tax"] < zh_result.results_dict["total_tax"]


class TestMilestone3BlockerFixes:
    """Targeted regression tests for the Milestone 3 audit blocker resolutions."""

    def test_biel_bienne_uses_correct_165_percent_multiplier(self):
        """Biel/Bienne must resolve to 165% multiplier and not fall back silently to Bern (149%)."""
        loader = TaxRuleLoader()
        
        # Test 1: Canonical BFS code 352
        rules_canonical = loader.load(canton_code="BE", municipality_code="352", tax_year=2025)
        assert rules_canonical.municipality_multiplier == 165
        assert rules_canonical.municipality_name == "Biel/Bienne"

        # Test 2: Legacy alias 942
        rules_alias = loader.load(canton_code="BE", municipality_code="942", tax_year=2025)
        assert rules_alias.municipality_multiplier == 165
        assert rules_alias.municipality_name == "Biel/Bienne"

        # Test 3: Name resolution
        rules_name = loader.load(canton_code="BE", municipality_code="Biel/Bienne", tax_year=2025)
        assert rules_name.municipality_multiplier == 165
        assert rules_name.municipality_name == "Biel/Bienne"

    def test_unrecognized_municipality_raises_error(self):
        """Unrecognized municipality code must raise TaxRuleNotFoundError without silent substitution."""
        loader = TaxRuleLoader()
        with pytest.raises(TaxRuleNotFoundError) as exc_info:
            loader.load(canton_code="BE", municipality_code="99999", tax_year=2025)
        assert "municipality_multiplier[99999]" in str(exc_info.value)

    def test_securities_statement_merged_into_taxable_wealth_and_dividends(self):
        """Securities positions and dividend income must be included in taxable wealth and income."""
        loader = TaxRuleLoader()
        rules = loader.load(canton_code="ZH", municipality_code="261", tax_year=2025)
        engine = TaxCalculationEngine(rules)

        class ProfileWithSecurities:
            personal_data = {"marital_status": "single"}
            income_data = {
                "employment_income": 100000,
                "dividend_income": 5000,
            }
            wealth_data = {
                "bank_accounts": [{"balance": 50000}],
                "securities_positions": [
                    {"broker_name": "Swissquote", "total_value_chf": 150000, "name": "Global Equity ETF"}
                ],
            }
            deductions_data = {"pillar3a_contributions": 7258}
            liabilities_data = {}

        class TR:
            canton_code = "ZH"
            municipality_code = "261"
            municipality_name = "Zürich"
            tax_year = 2025

        result = engine.calculate(ProfileWithSecurities(), TR())
        # Taxable wealth should reflect bank (50k) + securities (150k) minus social deduction (76k)
        # 200,000 - 76,000 = 124,000
        assert result.results_dict["taxable_wealth"] > Decimal("100000")
        # Taxable income should include dividend income (5,000)
        assert result.results_dict["taxable_income"] > Decimal("80000")

    def test_2025_and_2026_tax_calculations_across_all_7_cantons(self):
        """Verify deterministic calculation across all 7 supported cantons for both 2025 and 2026."""
        loader = TaxRuleLoader()
        cantons = ["ZH", "BE", "ZG", "SZ", "SG", "AG", "BS"]
        
        class BaseProfile:
            personal_data = {"marital_status": "single"}
            income_data = {"employment_income": 120000}
            wealth_data = {"bank_accounts": [{"balance": 80000}]}
            deductions_data = {"pillar3a_contributions": 7258}
            liabilities_data = {}

        for canton in cantons:
            for year in (2025, 2026):
                rules = loader.load(canton_code=canton, municipality_code=None, tax_year=year)
                assert rules.canton_code == canton
                assert rules.tax_year == year
                assert rules.municipality_multiplier > 0
                
                class C_TR:
                    canton_code = canton
                    municipality_code = rules.municipality_code
                    municipality_name = rules.municipality_name
                    tax_year = year

                calc_res = TaxCalculationEngine(rules).calculate(BaseProfile(), C_TR())
                assert calc_res.results_dict["total_tax"] > 0
                assert calc_res.results_dict["federal_income_tax"] > 0
                assert calc_res.results_dict["cantonal_income_tax"] > 0
                assert calc_res.results_dict["municipal_income_tax"] > 0


class TestMilestone2Requirements:
    """Tests for Milestone 2 features: Dual-run deductions, 3% on Nettolohn, Box F/G, exact sums."""

    def test_dual_run_deductions_different_caps(self, zh_rules_2025):
        """Commuting cap is 5200 in ZH, 3300 in Federal. Dual run outputs separate values."""
        engine = TaxCalculationEngine(zh_rules_2025)

        class CommuteProfile:
            personal_data = {"marital_status": "single"}
            income = {"total_employment_income": 100000, "net_salary": 90000}
            wealth = {"bank_accounts": []}
            deductions = {
                "commuting_total": 7000,  # High commute expense above both caps
                "pillar3a_total": 7258,
            }
            liabilities = {}
            securities = []
            real_estate = []

        class TR:
            canton_code = "ZH"
            municipality_code = "261"
            municipality_name = "Zürich"
            tax_year = 2025

        res = engine.calculate(CommuteProfile(), TR())
        # Canton commuting cap is 5200, Federal is 3300
        # Canton deductions total should be strictly greater than Federal deductions total
        assert res.canton_deductions_total > res.federal_deductions_total
        # Federal taxable income should be strictly greater than Canton taxable income
        assert res.federal_taxable_income > res.canton_taxable_income
        # Exact sum property verified
        assert res.canton_deductions_total == sum(d["amount"] for d in res.canton_deductions_list)
        assert res.federal_deductions_total == sum(d["amount"] for d in res.federal_deductions_list)

    def test_work_expenses_3_pct_on_net_salary(self, zh_rules_2025):
        """Part A4: 3% professional expenses flat rate must be calculated on net salary (Nettolohn)."""
        engine = TaxCalculationEngine(zh_rules_2025)

        class NettoProfile:
            personal_data = {"marital_status": "single"}
            income = {
                "total_employment_income": 120000,  # Gross: 120,000 (3% would be 3,600)
                "net_salary": 80000,                # Netto: 80,000 (3% is 2,400)
            }
            wealth = {"bank_accounts": []}
            deductions = {}
            liabilities = {}
            securities = []
            real_estate = []

        class TR:
            canton_code = "ZH"
            municipality_code = "261"
            municipality_name = "Zürich"
            tax_year = 2025

        res = engine.calculate(NettoProfile(), TR())
        prof_item = next(d for d in res.canton_deductions_list if d["code"] == "work_expenses_flat")
        # 3% of 80,000 = 2,400 CHF (bounded between 2,000 and 4,000)
        assert prof_item["amount"] == Decimal("2400.00")

    def test_box_f_company_car_zero_commute_deduction(self, zh_rules_2025):
        """Part B3: Box F (company car / unentgeltliche Beförderung) means commute deduction is CHF 0."""
        engine = TaxCalculationEngine(zh_rules_2025)

        class CompanyCarProfile:
            personal_data = {"marital_status": "single"}
            income = {
                "total_employment_income": 100000,
                "net_salary": 90000,
                "has_company_car": True,  # Box F
            }
            wealth = {"bank_accounts": []}
            deductions = {
                "commuting_total": 4000,  # Claimed 4000, but Box F is ticked!
            }
            liabilities = {}
            securities = []
            real_estate = []

        class TR:
            canton_code = "ZH"
            municipality_code = "261"
            municipality_name = "Zürich"
            tax_year = 2025

        res = engine.calculate(CompanyCarProfile(), TR())
        # Commute item should not be in active deductions or must have amount 0
        commute_items = [d for d in res.canton_deductions_list if "commute" in d["code"]]
        assert len(commute_items) == 0 or all(d["amount"] == Decimal("0") for d in commute_items)

    def test_box_g_canteen_reduced_meal_deduction(self, zh_rules_2025):
        """Part B3: Box G (canteen / Lunch-Check) reduces meal deduction to CHF 1'600."""
        engine = TaxCalculationEngine(zh_rules_2025)

        class CanteenProfile:
            personal_data = {"marital_status": "single"}
            income = {
                "total_employment_income": 90000,
                "net_salary": 80000,
                "has_canteen": True,  # Box G
            }
            wealth = {"bank_accounts": []}
            deductions = {}
            liabilities = {}
            securities = []
            real_estate = []

        class TR:
            canton_code = "ZH"
            municipality_code = "261"
            municipality_name = "Zürich"
            tax_year = 2025

        res = engine.calculate(CanteenProfile(), TR())
        meal_item = next(d for d in res.canton_deductions_list if "meal" in d["code"])
        assert meal_item["amount"] == Decimal("1600.00")

    def test_legacy_shift_meal_value_does_not_create_a_deduction(self, zh_rules_2025):
        """Deprecated shift-work UI data must be fail-safe until lunch eligibility is confirmed."""
        engine = TaxCalculationEngine(zh_rules_2025)

        class LegacyMealProfile:
            personal_data = {"marital_status": "single"}
            income = {"net_salary": 80000}
            wealth = {"bank_accounts": []}
            deductions = {"meal_type": "shift"}
            liabilities = {}
            securities = []
            real_estate = []

        class TR:
            canton_code = "ZH"
            municipality_code = "261"
            municipality_name = "Zürich"
            tax_year = 2025

        res = engine.calculate(LegacyMealProfile(), TR())
        meal_items = [d for d in res.canton_deductions_list if "meal" in d["code"]]
        assert not meal_items or all(d["amount"] == Decimal("0") for d in meal_items)

    def test_commute_mode_bike_flat_rate(self, zh_rules_2025):
        """Part B4: Velo / Bike gets flat CHF 700 deduction."""
        engine = TaxCalculationEngine(zh_rules_2025)

        class BikeProfile:
            personal_data = {"marital_status": "single"}
            income = {"total_employment_income": 80000, "net_salary": 75000}
            wealth = {"bank_accounts": []}
            deductions = {"commute_mode": "bike"}
            liabilities = {}
            securities = []
            real_estate = []

        class TR:
            canton_code = "ZH"
            municipality_code = "261"
            municipality_name = "Zürich"
            tax_year = 2025

        res = engine.calculate(BikeProfile(), TR())
        bike_item = next(d for d in res.canton_deductions_list if d["code"] == "commute_bike")
        assert bike_item["amount"] == Decimal("700.00")

    def test_estimate_label_and_display(self, zh_rules_2025):
        """Part A3 & A4: Tax totals must strictly be labeled « ca. CHF … »."""
        engine = TaxCalculationEngine(zh_rules_2025)

        class SimpleProfile:
            personal_data = {"marital_status": "single"}
            income = {"total_employment_income": 85000, "net_salary": 78000}
            wealth = {"bank_accounts": []}
            deductions = {"pillar3a_total": 7258}
            liabilities = {}
            securities = []
            real_estate = []

        class TR:
            canton_code = "ZH"
            municipality_code = "261"
            municipality_name = "Zürich"
            tax_year = 2025

        res = engine.calculate(SimpleProfile(), TR())
        assert res.estimate_label == "ca. CHF"
        assert res.total_tax_display.startswith("« ca. CHF")
        assert res.total_tax_display.endswith("»")

    def test_non_security_assets_are_not_silently_dropped(self, zh_rules_2025):
        """Cash, vehicles, surrender values, and listed other assets form taxable wealth."""
        engine = TaxCalculationEngine(zh_rules_2025)

        class AssetProfile:
            personal_data = {"marital_status": "single"}
            income_data = {"net_salary": 80000}
            wealth_data = {
                "cash_value": 12000,
                "gold_value": 8000,
                "life_insurance_value": 15000,
                "vehicles": [{"vehicle_type": "car", "value": 10000}],
                "other_assets": [{"description": "Art", "value": 5000}],
            }
            deductions_data = {}
            liabilities_data = {}

        class TR:
            canton_code = "ZH"
            municipality_code = "261"
            municipality_name = "Zürich"
            tax_year = 2025

        normalized = _adapt_profile(AssetProfile(), rules=zh_rules_2025)
        assert normalized.other_assets == Decimal("50000")

    def test_public_transport_without_actual_ticket_cost_is_not_estimated(self):
        """A route alone is not evidence of a deductible public-transport price."""
        from app.services.commuting_service import CommutingService

        result = CommutingService().calculate_deduction(
            canton_code="ZH",
            transport_method="public_transport",
            distance_km_one_way=20,
            public_transport_subscription_chf=None,
        )
        assert result.raw_annual_expense_chf == 0
        assert result.cantonal_deduction_chf == 0




@pytest.mark.parametrize("year", [2025, 2026])
@pytest.mark.parametrize("remainder, expected", [(1811, 1000), (999, 0), (2000, 2000)])
def test_zurich_wealth_assessment_and_explanation_punctuation(year, remainder, expected):
    rules = _load_ruleset("ZH", year)
    class Profile:
        personal_data = {"marital_status": "single"}
        income_data = {"net_salary": 62055}
        wealth_data = {"bank_accounts": [{"balance": int(rules.wealth_social_deduction_per_taxpayer) + remainder}]}
        deductions_data = {"donations": 200}
        liabilities_data = {}

    class Return:
        canton_code = "ZH"
        municipality_code = "261"
        tax_year = year

    result = TaxCalculationEngine(rules).calculate(Profile(), Return())
    assert result.taxable_wealth == expected
    explanations = [item["explanation"] for item in result.canton_deductions_list]
    assert any("(CHF 62'055), Min. CHF" in text and ", Max." in text for text in explanations)
    assert any("Mindestbetrag CHF 100, max. 20%" in text for text in explanations)
