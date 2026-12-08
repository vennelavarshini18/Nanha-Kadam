from __future__ import annotations

from datetime import date, datetime
from typing import Literal, Optional, Union

from pydantic import BaseModel, ConfigDict, Field

from app.models.enums import SupplyReportKind
from app.schemas.data_integrity import WardIntegrityReview
from app.schemas.entities import ReferralRead
from app.schemas.risk import GuidelineSnippetRead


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


class DqEventRead(BaseModel):
    dq_id: str
    ward_id: str
    user_id: Optional[str] = None
    meas_id: Optional[str] = None
    type: str
    severity: str
    source: Optional[str] = None
    detected_at: datetime
    resolved: bool
    resolution: Optional[str] = None


class DqResolveRequest(BaseModel):
    status: Literal["re-measured", "confirmed", "device issue"]
    note: Optional[str] = Field(default=None, max_length=300)


class SupervisorDqResponse(BaseModel):
    same_minute_bulk: list[SameMinuteBulkItem] = Field(default_factory=list)
    shrinking_heights: list[ShrinkingHeightItem] = Field(default_factory=list)
    terminal_digit_heaping: list[TerminalDigitHeapingItem] = Field(default_factory=list)
    total_same_minute_batches: int = 0
    total_shrinking_heights: int = 0
    total_heaping_flagged: int = 0
    unresolved_events_count: int = 0
    resolved_events_count: int = 0
    events_by_type: dict[str, int] = Field(default_factory=dict)
    integrity_review: Optional[WardIntegrityReview] = None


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
    stockout_rate: float = 0.0
    is_bottleneck: bool = False


class SupervisorThrResponse(BaseModel):
    period: Optional[str] = None
    total_entitled: int
    total_collected: int
    total_stockout: int
    total_family_absent: int
    total_migrated: int
    total_other_missed: int
    bottleneck_wards: list[str] = Field(default_factory=list)
    wards: list[SupervisorThrWardItem] = Field(default_factory=list)


class SupplyReportCreate(BaseModel):
    ward_id: Optional[str] = None
    month: Optional[str] = Field(default=None, max_length=16)
    kind: SupplyReportKind
    note: Optional[str] = Field(default=None, max_length=500)
    client_uuid: Optional[str] = None


class SupplyReportRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    report_id: str
    ward_id: str
    month: str
    kind: str
    note: Optional[str] = None
    reported_by: str
    reported_at: datetime
    status: str
    client_uuid: str
    updated_at: datetime
    version: int


class SupervisorThrCausesResponse(BaseModel):
    period: Optional[str] = None
    bottleneck_threshold: float = 0.25
    bottleneck_wards: list[str] = Field(default_factory=list)
    total_entitled: int
    total_collected: int
    total_stockout: int
    total_family_absent: int
    total_migrated: int
    total_other_missed: int
    cdpo_draft_hi: str
    wards: list[SupervisorThrWardItem] = Field(default_factory=list)
    supply_reports: list[SupplyReportRead] = Field(default_factory=list)


class TrainingModuleItem(BaseModel):
    module: str
    module_name: Optional[str] = None
    attempt: int
    status: Optional[str] = None
    completed_on: Optional[datetime] = None


class AwwReadinessItem(BaseModel):
    recommended_cases: list[str] = Field(default_factory=list)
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
    recommended_cases: list[str] = Field(default_factory=list)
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
    coaching_count: int = 0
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
    coaching_count: int = 0
    total_visits: int
    verified_count: int
    near_count: int
    unverified_count: int
    verified_pct: float
    wards: list[SupervisorVisitWardItem] = Field(default_factory=list)


class ClusterSignalStatusItem(BaseModel):
    signal_id: str
    ward_id: str
    week: str
    active_children: int
    drift_n: int
    drift_rate: float
    drift_pct: float
    baseline_rate: float
    ewma: float
    ewma_ucl: float
    cluster_flag: bool
    top_triggers: list[str] = Field(default_factory=list)


class ClusterAskRequest(BaseModel):
    question_hi: str = Field(..., min_length=1, max_length=500)


class ClusterInvestigateResponse(BaseModel):
    ward_id: str
    week: str
    trace: list[dict] = Field(default_factory=list)
    hypotheses: list[dict] = Field(default_factory=list)
    bmo_draft_hi: str
    cdpo_draft_hi: str = ""
    answer_hi: str = ""
    provider_used: str


class ImpactStoryRead(BaseModel):
    story_type: Literal["RECOVERY", "EARLY_CATCH", "FOLLOW_THROUGH", "EFFORT_UNDER_CONSTRAINT", "STEADY_WORK", "FRESH_START"]
    facts: dict[str, Union[int, str]] = Field(default_factory=dict)
    window_start: date
    window_end: date
    next_action: str
    next_child: Optional[str] = None
    praise_hi: str
    praise_en: str
    next_step_hi: str
    next_step_en: str
    citations: list[GuidelineSnippetRead] = Field(default_factory=list)
    feedback_mode: Literal["DETERMINISTIC_RAG", "ONLINE_LLM_RAG"]


class WorkerImpactRead(BaseModel):
    id: str
    user_id: Optional[str] = None
    ward_id: str
    month: str
    children_followed: int = 0
    flagged_early: int = 0
    improved: int = 0
    yellow_to_green: int = 0
    red_to_yellow: int = 0
    on_time_pct: Optional[int] = None
    on_time_streak: int = 0
    verified_visits_month: int = 0
    badges: list[str] = Field(default_factory=list)
    actions_closed: int = 0
    actions_opened: int = 0
    on_time_followups: int = 0
    referrals_completed: int = 0
    visits_confirmed: int = 0
    counselling_plays: int = 0
    verified_at: Optional[datetime] = None
    verified_by: Optional[str] = None
    praise_note: Optional[str] = None
    top_triggers: list[str] = Field(default_factory=list)
    focus_signals: dict[str, int] = Field(default_factory=dict)
    feedback_hi: str = ""
    feedback_en: str = ""
    next_focus_hi: str = ""
    next_focus_en: str = ""
    citations: list[GuidelineSnippetRead] = Field(default_factory=list)
    feedback_mode: Optional[str] = None
    story: Optional[ImpactStoryRead] = None


class SupervisorImpactResponse(BaseModel):
    month: str
    non_ranking: bool = True
    items: list[WorkerImpactRead] = Field(default_factory=list)


class ImpactVerifyRequest(BaseModel):
    month: Optional[str] = None
    praise_note: Optional[str] = Field(default=None, max_length=500)
    verified_at: Optional[datetime] = None
