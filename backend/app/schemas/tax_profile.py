"""
Pydantic v2 schemas for TaxProfile and its nested structures.
"""

from __future__ import annotations

from typing import Any, Dict, List, Literal, Optional, Union
from uuid import UUID, uuid4
from datetime import datetime, date
from decimal import Decimal, ROUND_DOWN

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.core.validators import validate_birth_date, validate_swiss_ahv


# ── Nested sub-schemas ────────────────────────────────────────────────────────


class ChildData(BaseModel):
    model_config = ConfigDict(extra="allow")

    name: Optional[str] = None
    birth_year: Optional[int] = Field(default=None, ge=1900, le=datetime.now().year)
    date_of_birth: Optional[str] = None  # ISO date string
    custody: Optional[str] = None  # joint | full | none
    residence: Optional[Literal["me", "other", "alt", "together"]] = None
    address: Optional[str] = None
    initial_education: Optional[bool] = None
    main_support: Optional[bool] = None
    school_or_company: Optional[str] = None
    education_end: Optional[str] = None
    alimony_other_person: Optional[bool] = None

    @field_validator("date_of_birth", "education_end")
    @classmethod
    def valid_iso_date(cls, value: Optional[str]) -> Optional[str]:
        if value in (None, ""):
            return value
        return date.fromisoformat(value).isoformat()


class SupportedPerson(BaseModel):
    first_name: Optional[str] = None
    last_name: Optional[str] = None
    birth_year: Optional[int] = Field(default=None, ge=1900, le=datetime.now().year)
    address: Optional[str] = None
    support_amount: Optional[float] = Field(None, ge=0, allow_inf_nan=False)


class PersonalData(BaseModel):
    model_config = ConfigDict(extra="allow")

    first_name: Optional[str] = None
    last_name: Optional[str] = None
    date_of_birth: Optional[str] = None
    civil_status: Optional[str] = None  # single | married | divorced | widowed | separated
    ahv_number: Optional[str] = None  # 756.XXXX.XXXX.XX format
    address_street: Optional[str] = None
    address_zip: Optional[str] = None
    address_city: Optional[str] = None
    nationality: Optional[str] = None
    # Spouse fields (if married)
    spouse_confession: Optional[str] = None
    spouse_first_name: Optional[str] = None
    spouse_last_name: Optional[str] = None
    spouse_ahv_number: Optional[str] = None
    spouse_date_of_birth: Optional[str] = None
    children: List[ChildData] = Field(default_factory=list)
    supported_persons: List[SupportedPerson] = Field(default_factory=list)

    @field_validator("date_of_birth", "spouse_date_of_birth")
    @classmethod
    def validate_adult_birth_date(cls, value: Optional[str]) -> Optional[str]:
        """Reject future, malformed, and implausible adult dates at the API boundary."""
        if value in (None, ""):
            return value
        if not validate_birth_date(value):
            raise ValueError("Enter a valid past date for an adult (DD.MM.YYYY or YYYY-MM-DD).")
        return value

    @field_validator("ahv_number", "spouse_ahv_number")
    @classmethod
    def validate_ahv_checksum(cls, value: Optional[str]) -> Optional[str]:
        """Validate the NAVS13 checksum whenever an AHV number is supplied."""
        if value in (None, ""):
            return value
        if not validate_swiss_ahv(value):
            raise ValueError("Enter a valid 13-digit AHV/NAVS number.")
        return value


class OtherIncomeItem(BaseModel):
    description: str
    amount: float


class IncomeData(BaseModel):
    model_config = ConfigDict(extra="allow")

    net_salary: Optional[float] = Field(None, ge=0, allow_inf_nan=False)
    employment_income: Optional[float] = None
    employment_income_spouse: Optional[float] = None
    self_employment_income: Optional[float] = None
    pension_income: Optional[float] = None
    rental_income: Optional[float] = None
    dividend_income: Optional[float] = None
    interest_income: Optional[float] = None
    capital_gains: Optional[float] = None
    alimony_received: Optional[float] = None
    child_alimony_received: Optional[float] = Field(None, ge=0, allow_inf_nan=False)
    unemployment_income: Optional[float] = Field(None, ge=0, allow_inf_nan=False)
    qualified_participations_income: Optional[float] = Field(None, ge=0, allow_inf_nan=False)
    capital_payments: Optional[float] = Field(None, ge=0, allow_inf_nan=False)
    other_income: List[OtherIncomeItem] = Field(default_factory=list)

    @field_validator("net_salary", "employment_income", "employment_income_spouse", "pension_income", "alimony_received", "child_alimony_received", "unemployment_income", "qualified_participations_income", "capital_payments")
    @classmethod
    def whole_income(cls, value: Optional[float]) -> Optional[float]:
        return float(Decimal(str(value)).to_integral_value(rounding=ROUND_DOWN)) if value is not None else None


class BankAccount(BaseModel):
    model_config = ConfigDict(extra="allow")

    iban: Optional[str] = None
    bank_name: Optional[str] = None
    balance_chf: Optional[float] = None
    currency: str = "CHF"
    account_type: Optional[str] = None  # savings | current


class SecurityPosition(BaseModel):
    model_config = ConfigDict(extra="allow")

    isin: Optional[str] = None
    name: Optional[str] = None
    quantity: Optional[float] = None
    value_chf: Optional[float] = None
    dividend_chf: Optional[float] = None
    asset_class: Optional[str] = None  # equity | bond | fund | crypto | other


class RealEstateProperty(BaseModel):
    address: Optional[str] = None
    canton: Optional[str] = None
    egrid: Optional[str] = None  # Swiss property register number
    ownership_share: Optional[float] = None  # 0.0 to 1.0
    market_value: Optional[float] = None
    rental_value: Optional[float] = None  # Eigenmietwert
    mortgage: Optional[float] = None
    property_type: Optional[str] = None  # apartment | house | commercial | land


class Vehicle(BaseModel):
    vehicle_type: Optional[str] = None  # car | motorcycle | boat | aircraft
    value: Optional[float] = None
    description: Optional[str] = None


class OtherAsset(BaseModel):
    description: str
    value: float


class WealthData(BaseModel):
    model_config = ConfigDict(extra="allow")

    bank_accounts: List[BankAccount] = Field(default_factory=list)
    securities: List[SecurityPosition] = Field(default_factory=list)
    real_estate: List[RealEstateProperty] = Field(default_factory=list)
    vehicles: List[Vehicle] = Field(default_factory=list)
    life_insurance_value: Optional[float] = None
    pillar2_capital: Optional[float] = None
    pillar3a_capital: Optional[float] = None
    other_assets: List[OtherAsset] = Field(default_factory=list)
    inheritance_gift_received: Optional[float] = Field(None, ge=0, allow_inf_nan=False)


class OtherDeduction(BaseModel):
    description: str
    amount: float


class SpouseWorkData(BaseModel):
    commute_mode: Literal["pt", "bike", "car", "foot"] = "pt"
    ticket_cost: float = Field(default=0, ge=0)
    commute_km_one_way: float = Field(default=0, ge=0)
    car_reason: Literal["", "noov", "time", "employer", "health"] = ""
    working_days: int = Field(default=240, ge=0, le=240)
    holidays: int = Field(default=25, ge=0, le=240)
    home_office_days: int = Field(default=0, ge=0, le=240)
    meal_type: Literal["none", "out", "cheap", "shift_meals"] = "none"
    meal_shift_days: int = Field(default=0, ge=0, le=366)
    has_pillar2: bool = True


class DeductionsData(BaseModel):
    model_config = ConfigDict(extra="allow")

    professional_expenses: Optional[float] = None
    travel_expenses: Optional[float] = None
    meal_expenses: Optional[float] = None
    work_from_home_days: Optional[int] = None
    pillar2_contributions: Optional[float] = None
    pillar3a_contributions: Optional[float] = None
    health_insurance_premiums: Optional[float] = None
    medical_expenses: Optional[float] = Field(default=None, ge=0, allow_inf_nan=False)
    spouse_work: Optional[SpouseWorkData] = None
    pillar3a_spouse: Optional[float] = Field(default=None, ge=0, allow_inf_nan=False)
    alimony_paid: Optional[float] = None
    kid_alimony_paid: Optional[float] = Field(None, ge=0, allow_inf_nan=False)
    depot_fees: Optional[float] = Field(None, ge=0, allow_inf_nan=False)
    handicap_costs: Optional[float] = Field(None, ge=0, allow_inf_nan=False)
    childcare_expenses: Optional[float] = None
    donations: Optional[float] = None
    debt_interest: Optional[float] = None
    other_deductions: List[OtherDeduction] = Field(default_factory=list)

    @field_validator("medical_expenses", "donations", "health_insurance_premiums", "pillar3a_contributions", "pillar3a_spouse", "debt_interest", "travel_expenses", "meal_expenses", "professional_expenses")
    @classmethod
    def truncate_to_whole_francs(cls, value: Optional[float]) -> Optional[float]:
        return float(Decimal(str(value)).to_integral_value(rounding=ROUND_DOWN)) if value is not None else None


class Mortgage(BaseModel):
    property_address: Optional[str] = None
    lender: Optional[str] = None
    outstanding_balance: Optional[float] = None
    interest_rate: Optional[float] = None


class Loan(BaseModel):
    lender: Optional[str] = None
    outstanding_balance: Optional[float] = None
    interest_rate: Optional[float] = None
    purpose: Optional[str] = None


class LiabilitiesData(BaseModel):
    model_config = ConfigDict(extra="allow")

    mortgages: List[Mortgage] = Field(default_factory=list)
    loans: List[Loan] = Field(default_factory=list)
    other_liabilities: Optional[float] = None


# ── AI-generated advisory structures ─────────────────────────────────────────


class TaxFlag(BaseModel):
    flag_type: str  # error | warning | info | optimisation
    field: Optional[str] = None
    message: str
    severity: Literal["low", "medium", "high", "critical"] = "medium"


class TaxQuestion(BaseModel):
    model_config = ConfigDict(extra="allow")

    id: str = Field(default_factory=lambda: str(uuid4()))
    category: str = "personal"  # personal | income | wealth | deductions | liabilities
    question: str = ""
    answer: Optional[str] = None
    is_answered: bool = False
    is_required: bool = False
    field_hint: Optional[str] = None  # dotted path in the profile, e.g. "income.employment_income"
    options: Optional[List[str]] = None


# ── Top-level profile schemas ─────────────────────────────────────────────────


class TaxProfileResponse(BaseModel):
    """Full tax profile returned to the client."""

    model_config = ConfigDict(from_attributes=True)

    id: Union[UUID, str]
    tax_return_id: Union[UUID, str]
    personal_data: Optional[PersonalData] = None
    income_data: Optional[IncomeData] = None
    wealth_data: Optional[WealthData] = None
    deductions_data: Optional[DeductionsData] = None
    liabilities_data: Optional[LiabilitiesData] = None
    tax_questions: Optional[List[TaxQuestion]] = None
    tax_flags: Optional[List[TaxFlag]] = None
    completeness_score: Optional[int] = None
    notes: Optional[str] = None
    created_at: Optional[datetime] = None
    updated_at: Optional[datetime] = None

    @field_validator("personal_data", mode="before")
    @classmethod
    def omit_invalid_legacy_ahv(cls, value: Any) -> Any:
        # Older document imports could save an invalid AHV number. Keep the
        # return editable so the customer can supply the correct number.
        if not isinstance(value, dict):
            return value
        return {
            key: None if key in ("ahv_number", "spouse_ahv_number") and item and not validate_swiss_ahv(item) else item
            for key, item in value.items()
        }

    @field_validator("tax_questions", mode="before")
    @classmethod
    def coerce_tax_questions(cls, v: Any) -> Any:
        if v is None:
            return []
        if isinstance(v, dict):
            coerced = []
            for q_id, q_val in v.items():
                if isinstance(q_val, dict):
                    coerced.append({
                        "id": str(q_val.get("id", q_id)),
                        "category": str(q_val.get("category", "personal")),
                        "question": str(q_val.get("question", str(q_id).replace("_", " ").capitalize())),
                        "answer": str(q_val.get("answer")) if q_val.get("answer") is not None else None,
                        "is_answered": bool(q_val.get("is_answered", q_val.get("answer") is not None)),
                        "is_required": bool(q_val.get("is_required", False)),
                        "field_hint": q_val.get("field_hint"),
                        "options": q_val.get("options"),
                    })
                else:
                    coerced.append({
                        "id": str(q_id),
                        "category": "personal",
                        "question": str(q_id).replace("_", " ").capitalize(),
                        "answer": str(q_val) if q_val is not None else None,
                        "is_answered": q_val is not None,
                        "is_required": False,
                    })
            return coerced
        if isinstance(v, list):
            coerced_list = []
            for item in v:
                if isinstance(item, dict):
                    coerced_list.append(item)
                elif hasattr(item, "__dict__"):
                    coerced_list.append(item.__dict__)
                elif isinstance(item, str):
                    coerced_list.append({
                        "id": item,
                        "category": "personal",
                        "question": item,
                        "is_answered": False,
                    })
            return coerced_list
        return []

    @field_validator("tax_flags", mode="before")
    @classmethod
    def coerce_tax_flags(cls, v: Any) -> Any:
        if v is None or not isinstance(v, list):
            return []
        return v


class TaxProfileUpdateRequest(BaseModel):
    """Payload for PUT /tax-returns/{id}/profile."""

    personal_data: Optional[PersonalData] = None
    income_data: Optional[IncomeData] = None
    wealth_data: Optional[WealthData] = None
    deductions_data: Optional[DeductionsData] = None
    liabilities_data: Optional[LiabilitiesData] = None
    notes: Optional[str] = None
