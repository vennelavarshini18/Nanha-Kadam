from __future__ import annotations

from datetime import date, datetime
from typing import Literal, Optional

from pydantic import BaseModel, ConfigDict, Field


class VhsndSessionCreate(BaseModel):
    ward_id: Optional[str] = None
    session_date: Optional[date] = None
    mode: Literal["LIVE", "BACKFILL"] = "LIVE"
    client_uuid: Optional[str] = None


class VhsndSessionRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    session_id: str
    ward_id: str
    session_date: date
    started_at: datetime
    ended_at: Optional[datetime] = None
    n_due: int
    n_measured: int
    n_absent: int
    mode: str
    client_uuid: str
    updated_at: datetime
    version: int


class VhsndDueChildRead(BaseModel):
    child_id: str
    name: Optional[str] = None
    name_hi: Optional[str] = None
    dob: date
    sex: str
    age_months: float
    tier: str = "GREEN"
    reason: Literal["RED_OPEN", "REMEASURE", "DUE"]
    last_weight_kg: Optional[float] = None
    last_len_ht_cm: Optional[float] = None
    last_muac_cm: Optional[float] = None
    last_measured_on: Optional[date] = None
    z_wfh: Optional[float] = None


class VhsndDueResponse(BaseModel):
    ward_id: str
    asof: date
    session_id: Optional[str] = None
    due_count: int
    children: list[VhsndDueChildRead] = Field(default_factory=list)


class VhsndSessionCloseRequest(BaseModel):
    n_measured: Optional[int] = Field(default=None, ge=0)
    n_absent: Optional[int] = Field(default=None, ge=0)
    ended_at: Optional[datetime] = None


class VhsndSessionCloseResponse(BaseModel):
    session: VhsndSessionRead
    l0_flagged_count: int = 0
    new_flags_count: int = 0
