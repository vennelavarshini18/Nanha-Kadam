from datetime import date
from typing import Any, Optional

from pydantic import BaseModel, Field


class DataIntegrityWarning(BaseModel):
    code: str
    message_en: str
    message_hi: str


class WardIntegrityAlert(DataIntegrityWarning):
    evidence: dict[str, Any]


class WardSpotCheck(BaseModel):
    child_id: str
    name: str
    name_hi: Optional[str] = None
    age_months: int
    last_weight_kg: float
    last_measured_date: date
    selection_reason_en: str
    selection_reason_hi: str


class WardIntegrityReview(BaseModel):
    ward_id: str
    asof: date
    alerts: list[WardIntegrityAlert] = Field(default_factory=list)
    spot_checks: list[WardSpotCheck] = Field(default_factory=list)
