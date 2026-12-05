from typing import Optional
from datetime import date, datetime
from pydantic import BaseModel, ConfigDict, Field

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


class RiskEvaluateRequest(BaseModel):
    child_id: str = Field(..., pattern=r"^chd_[A-Za-z0-9_-]+$")
    asof: date


class RiskEvaluateResponse(BaseModel):
    risk: RiskRead
    reasons: list[RiskReasonRead] = Field(default_factory=list)


class ActionDoneRequest(BaseModel):
    notes: Optional[str] = Field(default=None, max_length=500)


class ActionRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    action_id: str
    child_id: str
    created: datetime
    trigger: str
    tier: Tier
    action_code: str
    due: date
    status: ActionStatus
    resolved_at:Optional[datetime] = None
    client_uuid: str
    updated_at: datetime
    version: int
    deleted_at:Optional[datetime] = None
