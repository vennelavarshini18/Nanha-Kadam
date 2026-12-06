from __future__ import annotations

from datetime import date, datetime
from typing import Optional

from pydantic import BaseModel, Field

from app.schemas.entities import ReferralRead


class TierCounts(BaseModel):
    GREEN: int = 0
    YELLOW: int = 0
    RED: int = 0
    UNSCORED: int = 0


class SupervisorSummaryResponse(BaseModel):
    total_children: int
    tier_counts: TierCounts
    escalated_actions: int
    unconfirmed_nrc_count: int
    has_unconfirmed_nrc_banner: bool
    banner_msg_hi: Optional[str] = None
    unconfirmed_nrc_referrals: list[ReferralRead] = Field(default_factory=list)


class SameMinuteBulkItem(BaseModel):
    user_id: str
    ward_id: Optional[str] = None
    minute_utc: datetime
    count: int
    meas_ids: list[str] = Field(default_factory=list)


class ShrinkingHeightItem(BaseModel):
    child_id: str
    ward_id: Optional[str] = None
    prev_meas_id: str
    curr_meas_id: str
    prev_cm: float
    curr_cm: float
    delta_cm: float
    date: date


class TerminalDigitHeapingItem(BaseModel):
    user_id: str
    ward_id: Optional[str] = None
    total_measurements: int
    heaped_count: int
    heaping_rate: float
    flagged: bool


class SupervisorDqResponse(BaseModel):
    same_minute_bulk: list[SameMinuteBulkItem] = Field(default_factory=list)
    shrinking_heights: list[ShrinkingHeightItem] = Field(default_factory=list)
    terminal_digit_heaping: list[TerminalDigitHeapingItem] = Field(default_factory=list)
    total_same_minute_batches: int = 0
    total_shrinking_heights: int = 0
    total_heaping_flagged: int = 0


class SupervisorThrWardItem(BaseModel):
    ward_id: str
    ward_no: int
    ward_name: Optional[str] = None
    entitled_count: int
    collected_count: int
    uptake_rate: float
    stockout_count: int
    family_absent_count: int
    migrated_count: int
    other_missed_count: int


class SupervisorThrResponse(BaseModel):
    period: Optional[str] = None
    total_entitled: int
    total_collected: int
    total_stockout: int
    total_family_absent: int
    total_migrated: int
    total_other_missed: int
    wards: list[SupervisorThrWardItem] = Field(default_factory=list)


class TrainingModuleItem(BaseModel):
    module: str
    module_name: Optional[str] = None
    attempt: int
    status: Optional[str] = None
    completed_on: Optional[datetime] = None


class AwwReadinessItem(BaseModel):
    user_id: str
    name: str
    name_hi: Optional[str] = None
    ward_id: Optional[str] = None
    training_status: str
    badge_on: bool
    abhyas_completed: bool
    readiness_status: str
    coaching_suggestions: list[str] = Field(default_factory=list)
    modules_total: int
    modules_completed: int
    training_progress: list[TrainingModuleItem] = Field(default_factory=list)


class WorkerReadinessMeResponse(BaseModel):
    user_id: str
    ward_id: Optional[str] = None
    readiness_status: str
    encouragement_hi: str
    encouragement_en: str
    abhyas_completed: bool
    coaching_suggestions: list[str] = Field(default_factory=list)


class SupervisorReadinessResponse(BaseModel):
    total_awws: int
    abhyas_completed_count: int
    training_completed_count: int
    awws: list[AwwReadinessItem] = Field(default_factory=list)


class SupervisorVisitWardItem(BaseModel):
    ward_id: str
    ward_no: Optional[int] = None
    ward_name: Optional[str] = None
    aww_user_id: Optional[str] = None
    total_visits: int
    verified_count: int
    near_count: int
    unverified_count: int
    verified_pct: float


class SupervisorVisitsSummaryResponse(BaseModel):
    total_visits: int
    verified_count: int
    near_count: int
    unverified_count: int
    verified_pct: float
    wards: list[SupervisorVisitWardItem] = Field(default_factory=list)
