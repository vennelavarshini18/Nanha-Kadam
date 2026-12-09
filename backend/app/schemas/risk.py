from typing import Any, Literal, Optional
from datetime import date, datetime
from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.schemas.data_integrity import DataIntegrityWarning
from app.models.enums import ActionStatus, L1Class, L2Flag, Tier


class RiskReasonRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    reason_id: str
    child_id: str
    asof: date
    feature: str
    contribution: float
    reason_code: str


class RiskRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    child_id: str
    asof: date
    l1_class: L1Class
    l2_flags: list[L2Flag] = Field(default_factory=list)
    p30: float = Field(..., ge=0.0, le=1.0)
    p60: float = Field(..., ge=0.0, le=1.0)
    tier: Tier
    action_code: str
    forecast_weeks_low: Optional[float] = None
    forecast_weeks_high: Optional[float] = None
    tier_transition: Optional[Literal["ESCALATED", "HELD_RECOVERY", "STEP_DOWN", "RECOVERED", "STEADY"]] = Field(
        default=None, serialization_alias="tierTransition"
    )
    recovery_gate_reason: Optional[dict[str, str]] = Field(default=None, serialization_alias="recoveryGateReason")
    trigger: Optional[str] = None
    data_quality_warnings: list[DataIntegrityWarning] = Field(default_factory=list)


class RiskEvaluateRequest(BaseModel):
    child_id: str = Field(..., pattern=r"^chd_[A-Za-z0-9_-]+$")
    asof: date


class GuidelineSnippetRead(BaseModel):
    chunk_id: str
    topic: str
    age_band: str
    title_hi: str
    content_hi: str
    source: str
    score: float = 0.0


class GroundedActionAdviceRead(BaseModel):
    action_code: str
    age_band: Optional[str] = None
    trigger: Optional[str] = None
    action_title_hi: str
    action_detail_hi: str
    citations: list[GuidelineSnippetRead] = Field(default_factory=list)


class PoochhiyeQaRequest(BaseModel):
    question: Optional[str] = Field(default=None, max_length=500)
    question_hi: Optional[str] = Field(default=None, max_length=500)
    age_band: Optional[str] = Field(default=None, max_length=32)
    ward_id: Optional[str] = Field(default=None, min_length=1, max_length=64)
    asof: Optional[date] = None
    child_id: Optional[str] = Field(default=None, pattern=r"^chd_[A-Za-z0-9_-]+$", max_length=64)


class PoochhiyeQaResponse(BaseModel):
    refused: bool
    grounded: bool
    mode: str
    answer_hi: str
    answer_en: str
    similarity_score: float = 0.0
    citations: list[GuidelineSnippetRead] = Field(default_factory=list)
    provider_used: Optional[str] = None
    ward_id: Optional[str] = None
    trace: list[dict[str, Any]] = Field(default_factory=list)
    ward_facts: dict[str, Any] = Field(default_factory=dict)
    suggested_question: Optional[str] = None
    degraded: bool = False


class PoochhiyeHealthResponse(BaseModel):
    kb_loaded: bool
    kb_chunk_count: int
    llm_configured: bool
    db_ok: bool
    ward_tables_ok: bool
    version: str


class WhatIfRequest(BaseModel):
    thrCollected: bool = False
    attendanceImproved: bool = False
    vaccinesUpToDate: bool = False
    illnessPrevented: bool = False


class WhatIfResponse(BaseModel):
    p30_before: float
    p30_after: float
    delta: float
    band: str
    label_hi: str
    label_en: str
    disclaimer_hi: str
    disclaimer_en: str
    tier_unchanged: bool = True


class RiskEvaluateResponse(BaseModel):
    risk: RiskRead
    reasons: list[RiskReasonRead] = Field(default_factory=list)
    citations: list[GuidelineSnippetRead] = Field(default_factory=list)


class ActionDoneRequest(BaseModel):
    notes: Optional[str] = Field(default=None, max_length=500)
    override_not_applicable: bool = False
    override_reason: Optional[Literal[
        "MIGRATED_TEMPORARILY", "ALREADY_IN_NRC_HOSPITAL",
        "REFERRAL_DECLINED_COUNSELLED", "CONTEXT_NOT_APPLICABLE",
    ]] = None
    override_note: Optional[str] = Field(default=None, max_length=500)

    @model_validator(mode="after")
    def check_override(self):
        if self.override_not_applicable != (self.override_reason is not None):
            raise ValueError("Not-applicable actions require an override reason")
        return self


class ActionRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    action_id: str
    child_id: str
    created: datetime
    trigger: str
    tier: Tier
    action_code: str
    forecast_weeks_low: Optional[float] = None
    forecast_weeks_high: Optional[float] = None
    due: date
    status: ActionStatus
    resolved_at:Optional[datetime] = None
    override_not_applicable: bool = False
    override_reason: Optional[str] = None
    override_note: Optional[str] = None
    override_by: Optional[str] = None
    override_at: Optional[datetime] = None
    client_uuid: str
    updated_at: datetime
    version: int
    deleted_at:Optional[datetime] = None


class QueueItemRead(BaseModel):
    action_id: str
    child_id: str
    child_name: Optional[str] = None
    child_name_hi: Optional[str] = None
    age_months: float
    tier: Tier
    l1_class: L1Class = L1Class.NORMAL
    l2_flags: list[L2Flag] = Field(default_factory=list)
    action_code: str
    trigger: str
    due: date
    status: ActionStatus
    overdue: bool = False


class ScheduledWeighingRead(BaseModel):
    child_id: str
    child_name: Optional[str] = None
    child_name_hi: Optional[str] = None
    age_months: float
    last_measured_on: Optional[date] = None
    days_since_last: int


class WardQueueResponse(BaseModel):
    ward_id: str
    asof: date
    top_actions: list[QueueItemRead] = Field(default_factory=list)
    overdue_followups: list[QueueItemRead] = Field(default_factory=list)
    scheduled_weighings: list[ScheduledWeighingRead] = Field(default_factory=list)


class MaternalBeneficiaryRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    ward_id: str
    beneficiary_type: str = "MATERNAL"
    category: str
    name: str
    name_hi: Optional[str] = None
    gestation_or_postpartum_label: str
    gestation_or_postpartum_label_hi: Optional[str] = None
    tier: str
    reason_en: str
    reason_hi: str
    anc_pnc_status: Optional[str] = None
    thr_status: Optional[str] = None


class WardBeneficiariesResponse(BaseModel):
    ward_id: str
    maternal_beneficiaries: list[MaternalBeneficiaryRead] = Field(default_factory=list)
    maternal_count: int
    children_count: int
    total_count: int
