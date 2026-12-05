from datetime import date, datetime
from fastapi import APIRouter, HTTPException, Query, status

from app.schemas import (
    ActionRead,
    ChildCreate,
    ChildRead,
    LoginRequest,
    LoginResponse,
    MeasurementCreate,
    MeasurementRead,
    ReferralRead,
    RiskEvaluateRequest,
    RiskEvaluateResponse,
    SyncPullResponse,
    SyncPushRequest,
    SyncPushResponse,
    VoiceExtractRequest,
    VoiceMeasurementExtraction,
    WardMetricsWeeklyRead,
)

api_router = APIRouter()


@api_router.post("/auth/login", response_model=LoginResponse, tags=["auth"])
def auth_login(payload: LoginRequest) -> LoginResponse:
    raise HTTPException(
        status_code=status.HTTP_501_NOT_IMPLEMENTED,
        detail="Auth login not implemented in schema-only milestone",
    )


@api_router.post("/sync/push", response_model=SyncPushResponse, tags=["sync"])
def sync_push(payload: SyncPushRequest) -> SyncPushResponse:
    raise HTTPException(
        status_code=status.HTTP_501_NOT_IMPLEMENTED,
        detail="Sync push not implemented in schema-only milestone",
    )


@api_router.get("/sync/pull", response_model=SyncPullResponse, tags=["sync"])
def sync_pull(
    since: datetime | None = Query(default=None),
) -> SyncPullResponse:
    raise HTTPException(
        status_code=status.HTTP_501_NOT_IMPLEMENTED,
        detail="Sync pull not implemented in schema-only milestone",
    )


@api_router.get("/children", response_model=list[ChildRead], tags=["children"])
def list_children(
    ward_id: str | None = Query(default=None),
) -> list[ChildRead]:
    raise HTTPException(
        status_code=status.HTTP_501_NOT_IMPLEMENTED,
        detail="Children list not implemented in schema-only milestone",
    )


@api_router.post(
    "/children",
    response_model=ChildRead,
    status_code=status.HTTP_201_CREATED,
    tags=["children"],
)
def create_child(payload: ChildCreate) -> ChildRead:
    raise HTTPException(
        status_code=status.HTTP_501_NOT_IMPLEMENTED,
        detail="Child create not implemented in schema-only milestone",
    )


@api_router.post(
    "/measurements",
    response_model=MeasurementRead,
    status_code=status.HTTP_201_CREATED,
    tags=["measurements"],
)
def create_measurement(payload: MeasurementCreate) -> MeasurementRead:
    raise HTTPException(
        status_code=status.HTTP_501_NOT_IMPLEMENTED,
        detail="Measurement create not implemented in schema-only milestone",
    )


@api_router.post(
    "/voice/extract",
    response_model=VoiceMeasurementExtraction,
    tags=["voice"],
)
def extract_voice(payload: VoiceExtractRequest) -> VoiceMeasurementExtraction:
    raise HTTPException(
        status_code=status.HTTP_501_NOT_IMPLEMENTED,
        detail="Voice extract not implemented in schema-only milestone",
    )


@api_router.post(
    "/risk/evaluate",
    response_model=RiskEvaluateResponse,
    tags=["risk"],
)
def evaluate_risk(payload: RiskEvaluateRequest) -> RiskEvaluateResponse:
    raise HTTPException(
        status_code=status.HTTP_501_NOT_IMPLEMENTED,
        detail="Risk evaluate not implemented in schema-only milestone",
    )


@api_router.get("/actions", response_model=list[ActionRead], tags=["actions"])
def list_actions(
    ward_id: str | None = Query(default=None),
    asof: date | None = Query(default=None),
) -> list[ActionRead]:
    raise HTTPException(
        status_code=status.HTTP_501_NOT_IMPLEMENTED,
        detail="Actions list not implemented in schema-only milestone",
    )


@api_router.get("/referrals", response_model=list[ReferralRead], tags=["referrals"])
def list_referrals(
    ward_id: str | None = Query(default=None),
) -> list[ReferralRead]:
    raise HTTPException(
        status_code=status.HTTP_501_NOT_IMPLEMENTED,
        detail="Referrals list not implemented in schema-only milestone",
    )


@api_router.get(
    "/supervisor/wards",
    response_model=list[WardMetricsWeeklyRead],
    tags=["supervisor"],
)
def list_supervisor_wards(
    week: str | None = Query(default=None),
) -> list[WardMetricsWeeklyRead]:
    raise HTTPException(
        status_code=status.HTTP_501_NOT_IMPLEMENTED,
        detail="Supervisor wards not implemented in schema-only milestone",
    )
