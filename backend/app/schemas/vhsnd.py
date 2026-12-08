from __future__ import annotations

from datetime import date, datetime
from typing import Literal, Optional

from pydantic import BaseModel, ConfigDict, Field, model_validator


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
    scale_label: Optional[str] = None
    client_uuid: str
    updated_at: datetime
    version: int


class WeightCheckSample(BaseModel):
    meas_id: str = Field(min_length=1, max_length=64)
    expected_kg: float = Field(ge=1, le=35)
    original_kg: float = Field(ge=1, le=35)
    repeat_kg: Optional[float] = Field(default=None, ge=1, le=35)


class VhsndWeightCheckWrite(BaseModel):
    session_id: str = Field(min_length=1, max_length=64)
    eligible_count: int = Field(ge=5)
    shifted_count: int = Field(ge=3)
    direction: Literal["LOWER", "UPPER"]
    samples: list[WeightCheckSample] = Field(min_length=3, max_length=3)

    @model_validator(mode="after")
    def check_evidence(self):
        if self.shifted_count > self.eligible_count or self.shifted_count * 5 < self.eligible_count * 3:
            raise ValueError("A shared shift requires at least 60 percent of comparable readings")
        if len({row.meas_id for row in self.samples}) != len(self.samples):
            raise ValueError("Repeat readings must refer to distinct original measurements")
        if sum(row.repeat_kg is not None for row in self.samples) not in (0, len(self.samples)):
            raise ValueError("Submit all repeat readings together")
        return self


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
