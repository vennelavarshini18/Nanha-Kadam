from __future__ import annotations

from datetime import date
from typing import Optional

from pydantic import BaseModel, Field

from app.models.enums import ImmunisationSource, ImmunisationStatus, Tier


class VaccineScheduleItemRead(BaseModel):
    dose_code: str
    vaccine_name: str
    name_hi: str
    due_age_months: Optional[int] = None
    due_label_hi: Optional[str] = None
    due_date: Optional[date] = None
    given_date: Optional[date] = None
    status: str
    source: Optional[str] = None
    recorded_by: Optional[str] = None
    imm_id: Optional[str] = None
    schedule_source: Optional[str] = None


class VaccineMarkRequest(BaseModel):
    vaccine: str = Field(..., min_length=1, max_length=32)
    given: Optional[date] = None
    status: ImmunisationStatus = ImmunisationStatus.GIVEN
    source: ImmunisationSource = ImmunisationSource.CARD
    client_uuid: Optional[str] = None
    asof: Optional[date] = None


class ChildVaccinesResponse(BaseModel):
    child_id: str
    asof: date
    overdue_count: int
    due_count: int
    given_count: int
    upcoming_count: int
    unknown_count: int
    referral_prompt_hi: Optional[str] = None
    referral_prompt_en: Optional[str] = None
    risk_tier: Optional[Tier] = None
    schedule: list[VaccineScheduleItemRead] = Field(default_factory=list)
