"""
API Router for Deduction Rules and Contextual Info Texts — Milestone 2, Part A1 & B5.
"""
from __future__ import annotations

import logging
import math
from typing import Any, Dict, List, Optional

import httpx
from fastapi import APIRouter, Depends, HTTPException, Query, UploadFile, File, status
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.database import get_db
from app.core.security import get_current_user, get_current_admin_user
from app.models.user import User
from app.services.deduction_rules_service import deduction_rules_service
from app.services.question_info_service import question_info_service
from app.services.rules_data_service import rules_data_service
from app.services.tax_engine_service import TaxRuleLoader, TaxRuleNotFoundError

logger = logging.getLogger(__name__)

router = APIRouter(tags=["Tax Rules & Info"])


class CommutePoint(BaseModel):
    lat: float = Field(ge=-90, le=90)
    lon: float = Field(ge=-180, le=180)


class CommuteRoute(BaseModel):
    home: CommutePoint
    work: CommutePoint


@router.post("/rules/commute-distance", summary="Calculate one-way driving distance")
async def commute_distance(
    route: CommuteRoute,
    current_user: User = Depends(get_current_user),
) -> Dict[str, float]:
    if not settings.COMMUTE_OSRM_URL:
        raise HTTPException(status_code=503, detail="Route calculation is unavailable.")
    base_url = str(settings.COMMUTE_OSRM_URL).rstrip("/")
    points = f"{route.home.lon},{route.home.lat};{route.work.lon},{route.work.lat}"
    headers = {}
    if settings.COMMUTE_OSRM_TOKEN:
        headers["Authorization"] = f"Bearer {settings.COMMUTE_OSRM_TOKEN.get_secret_value()}"
    try:
        async with httpx.AsyncClient(timeout=6, headers=headers, trust_env=False) as client:
            response = await client.get(f"{base_url}/route/v1/driving/{points}", params={"overview": "false"})
            response.raise_for_status()
        distance = float(response.json()["routes"][0]["distance"])
        if math.isfinite(distance) and distance >= 0:
            return {"kilometres": round(distance / 1000, 1)}
    except (httpx.HTTPError, ValueError, TypeError, KeyError, IndexError):
        pass
    raise HTTPException(status_code=503, detail="Route calculation is unavailable.")


@router.get(
    "/rules/deduction-rules",
    summary="List deduction rules for canton, tax year, and tax level",
)
async def list_deduction_rules(
    canton: str = Query("ZH", description="Two-letter canton code"),
    tax_year: int = Query(2025, description="Tax assessment year"),
    level: Optional[str] = Query(None, description="'canton' or 'federal'"),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> Dict[str, Any]:
    """Retrieve official deduction rules from the database table."""
    canton_rules = await deduction_rules_service.get_rules_for_level(
        db, canton=canton, tax_year=tax_year, level="canton"
    )
    federal_rules = await deduction_rules_service.get_rules_for_level(
        db, canton=canton, tax_year=tax_year, level="federal"
    )

    def _serialize(rule):
        return {
            "canton": rule.canton,
            "tax_year": rule.tax_year,
            "level": rule.level,
            "code": rule.code,
            "form_field": rule.form_field,
            "type": rule.type,
            "value": rule.value,
            "min": rule.min_val,
            "max": rule.max_val,
            "base": rule.base,
            "conditions": rule.conditions,
            "depends_on": rule.depends_on,
            "source_url": rule.source_url,
            "source_page": rule.source_page,
            "status": rule.status,
        }

    commute = None
    try:
        rules = TaxRuleLoader().load_from_files(canton, "default", tax_year)
        limits = rules.cantonal_deductions
        commute = {
            "car_rate": limits.commuting_car_rate,
            "max": limits.commuting_max_chf,
            "bike": limits.commuting_bike_chf,
        }
    except (FileNotFoundError, TaxRuleNotFoundError):
        pass

    return {
        "canton": canton.upper(),
        "tax_year": tax_year,
        "commute": commute,
        "donations_min": rules_data_service.get_federal_rules(tax_year).get("donations_min"),
        "canton_rules": {k: _serialize(v) for k, v in canton_rules.items()},
        "federal_rules": {k: _serialize(v) for k, v in federal_rules.items()},
    }


@router.get(
    "/rules/info-texts",
    summary="Get contextual «i» information cards and tips for a canton and year",
)
async def get_question_info_texts(
    canton: str = Query("ZH", description="Two-letter canton code"),
    tax_year: int = Query(2025, description="Tax assessment year"),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
) -> Dict[str, Any]:
    """Retrieve 3-part contextual help text and deduction warnings per canton."""
    return await question_info_service.get_info_texts(db, canton=canton, tax_year=tax_year)


@router.post(
    "/rules/deduction-rules/import-csv",
    summary="Import or update deduction rules via CSV (Admin only)",
)
async def import_deduction_rules_csv(
    file: UploadFile = File(...),
    db: AsyncSession = Depends(get_db),
    admin_user: User = Depends(get_current_admin_user),
) -> Dict[str, Any]:
    """Admin endpoint to upload a new deduction_rules.csv without changing code."""
    content = (await file.read()).decode("utf-8")
    count = await deduction_rules_service.seed_from_csv(db, csv_text=content)
    return {
        "message": f"Successfully imported {count} deduction rules into the database.",
        "count": count,
    }


@router.get(
    "/rules/questions",
    summary="Get structured 14-card Step-3 question catalogue (Addendum 1 § 5)",
)
async def get_question_catalogue(
    canton: str = Query("ZH"),
    tax_year: int = Query(2025),
) -> Dict[str, Any]:
    """Return data-driven 14-card German question catalogue with conditions and missing hints."""
    return rules_data_service.get_question_catalogue(tax_year=tax_year, canton_code=canton)


@router.get(
    "/rules/receipts",
    summary="Get receipt attachment rules per canton and year (Addendum 1 § 4)",
)
async def get_receipt_rules(
    canton: str = Query("ZH"),
    tax_year: int = Query(2025),
) -> Dict[str, Any]:
    """Return required vs keep_only receipt rules, app annexes, and personal data rules."""
    return rules_data_service.get_receipt_rules(canton_code=canton, tax_year=tax_year)
