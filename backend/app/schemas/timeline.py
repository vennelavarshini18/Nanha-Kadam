from __future__ import annotations

from datetime import date, datetime
from typing import Any, Literal, Optional

from pydantic import BaseModel, ConfigDict, Field

from app.schemas.entities import ChildRead, MeasurementRead
from app.schemas.risk import ActionRead, RiskRead, RiskReasonRead


class AttendanceRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    child_id: str
    date: date
    attendance_id: Optional[str] = None
    ward_id: Optional[str] = None
    centre_day_id: Optional[str] = None
    present: bool
    hcm_taken: bool
    lethargic: bool
    client_uuid: str
    updated_at: datetime
    version: int
    deleted_at: Optional[datetime] = None


class ThrRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    child_id: str
    period: str
    thr_id: Optional[str] = None
    ward_id: Optional[str] = None
    month_idx: Optional[int] = None
    entitled: bool
    collected: bool
    collected_on: Optional[date] = None
    packets_given: Optional[int] = None
    miss_reason: Optional[str] = None
    verification_mode: Optional[str] = None
    stock_ledger_id: Optional[str] = None
    needs_review: Optional[bool] = None
    pickup_recorded_at: Optional[datetime] = None


class IllnessRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    ill_id: str
    child_id: str
    ward_id: Optional[str] = None
    month_idx: Optional[int] = None
    start: date
    end: Optional[date] = None
    duration_days: Optional[int] = None
    type: str
    severity: str
    source: Optional[str] = None
    treated: Optional[bool] = None
    client_uuid: str
    updated_at: datetime
    version: int
    deleted_at: Optional[datetime] = None


class ImmunisationRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    child_id: str
    vaccine: str
    imm_id: Optional[str] = None
    ward_id: Optional[str] = None
    dose_name: Optional[str] = None
    due_age_months: Optional[int] = None
    due: date
    given: Optional[date] = None
    status: str
    client_uuid: str
    updated_at: datetime
    version: int
    deleted_at: Optional[datetime] = None


class AshaNoteRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    note_id: str
    child_id: str
    ward_id: Optional[str] = None
    date: date
    author: str
    note_type: Optional[str] = None
    text_hi: str
    tags: Optional[list[str]] = None
    client_uuid: str
    updated_at: datetime
    version: int
    deleted_at: Optional[datetime] = None


class TimelineEvent(BaseModel):
    event_type: Literal[
        "MEASUREMENT",
        "ATTENDANCE",
        "THR",
        "ILLNESS",
        "IMMUNISATION",
        "ASHA_NOTE",
        "ACTION",
    ]
    event_date: date
    event_id: str
    summary: str
    details: dict[str, Any] = Field(default_factory=dict)


class ChildTimelineResponse(BaseModel):
    child: ChildRead
    measurements: list[MeasurementRead] = Field(default_factory=list)
    attendance: list[AttendanceRead] = Field(default_factory=list)
    thr: list[ThrRead] = Field(default_factory=list)
    illness: list[IllnessRead] = Field(default_factory=list)
    immunisation: list[ImmunisationRead] = Field(default_factory=list)
    asha_notes: list[AshaNoteRead] = Field(default_factory=list)
    current_risk: Optional[RiskRead] = None
    risk_reasons: list[RiskReasonRead] = Field(default_factory=list)
    active_action: Optional[ActionRead] = None
    timeline: list[TimelineEvent] = Field(default_factory=list)


class AttendanceActivityRequest(BaseModel):
    child_id: str = Field(..., pattern=r"^chd_[A-Za-z0-9_-]+$")
    date: date
    present: bool = True
    hcm_taken: bool = True
    activity_state: Literal["ACTIVE", "LESS_ACTIVE", "LETHARGIC"] = "ACTIVE"
    lethargic: Optional[bool] = None
    client_uuid: Optional[str] = None


class AttendanceActivityResponse(BaseModel):
    child_id: str
    date: date
    present: bool
    lethargic: bool
    activity_state: str
    danger_sign_triggered: bool
    tier: str
    l2_flags: list[str] = Field(default_factory=list)
    referral_prompt_hi: Optional[str] = None
    referral_prompt_en: Optional[str] = None
