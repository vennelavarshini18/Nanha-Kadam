from datetime import datetime
from typing import Optional, Any, Literal

from pydantic import BaseModel, ConfigDict, Field
from app.schemas.timeline import ThrRead


class SyncMetadata(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    client_uuid: str = Field(..., min_length=36, max_length=36)
    updated_at: datetime
    version: int = Field(default=1, ge=1)
    deleted_at:Optional[datetime] = None


class SyncRecord(BaseModel):
    table: Literal[
        "households",
        "thr_stock_ledger",
        "thr_callbacks",
        "thr_pickups",
        "child_onboarding",
        "child_enrollment_updates",
        "household_location_updates",
        "children",
        "measurements",
        "attendance",
        "illness",
        "immunisation",
        "visits",
        "asha_notes",
        "actions",
        "referrals",
        "vhsnd_session",
        "vhsnd_weight_checks",
        "followup_events",
        "supply_reports",
        "practice_case",
        "counselling_plays",
        "visit_followup_events",
    ]
    client_uuid: str = Field(..., min_length=36, max_length=36)
    updated_at: datetime
    version: int = Field(default=1, ge=1)
    deleted_at:Optional[datetime] = None
    payload: dict[str, Any]


class SyncPushRequest(BaseModel):
    device_id: str = Field(..., min_length=1, max_length=64)
    records: list[SyncRecord] = Field(default_factory=list)


class SyncPushResponse(BaseModel):
    accepted: int = 0
    conflicts: list[str] = Field(default_factory=list)
    rejected_indices: list[int] = Field(default_factory=list)
    rejection_reasons: dict[int, str] = Field(default_factory=dict)
    rejected_measurements: list[SyncRecord] = Field(default_factory=list)
    server_ts: datetime


class SyncPullResponse(BaseModel):
    since:Optional[datetime] = None
    records: list[SyncRecord] = Field(default_factory=list)
    ration_updates: list[ThrRead] = Field(default_factory=list)
    server_ts: datetime
