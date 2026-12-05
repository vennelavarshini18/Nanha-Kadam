"""FastAPI v1 endpoints for auth, sync, children, measurements, voice, risk, actions, referrals, and supervisor."""

from __future__ import annotations

import uuid
from datetime import date, datetime, timezone
from typing import Optional, Any

from fastapi import APIRouter, Body, Depends, HTTPException, Query, status
from sqlalchemy.orm import Session

from app.models.core import (
    Action,
    AshaNote,
    Attendance,
    Child,
    Illness,
    Immunisation,
    Measurement,
    MeasurementAudit,
    Referral,
    User,
    Visit,
)
from app.models.derived import WardMetricsWeekly
from app.models.enums import ActionStatus, Role
from app.schemas import (
    ActionDoneRequest,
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
    RiskRead,
    RiskReasonRead,
    SyncPullResponse,
    SyncPushRequest,
    SyncPushResponse,
    SyncRecord,
    VoiceExtractRequest,
    VoiceMeasurementExtraction,
    WardMetricsWeeklyRead,
)
from app.services.auth import (
    authenticate_user,
    create_access_token,
    enforce_ward_scope,
    get_current_user,
    get_db,
)
from app.services.l0_guardian import check_measurement_l0
from app.services.risk_engine import (
    escalate_overdue_red_actions,
    evaluate_child_risk,
    mark_action_done,
    score_measurement_who,
)
from app.services.voice_extractor import extract_voice_measurement

api_router = APIRouter()

_SYNC_MODEL_MAP: dict[str, tuple[Any, str]] = {
    "children": (Child, "child_id"),
    "measurements": (Measurement, "meas_id"),
    "attendance": (Attendance, "attendance_id"),
    "illness": (Illness, "ill_id"),
    "immunisation": (Immunisation, "imm_id"),
    "visits": (Visit, "visit_id"),
    "asha_notes": (AshaNote, "note_id"),
    "actions": (Action, "action_id"),
    "referrals": (Referral, "ref_id"),
}


def _to_utc(dt: datetime) -> datetime:
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def _parse_payload_value(col_type: Any, val: Any) -> Any:
    if val is None:
        return None
    type_name = type(col_type).__name__.lower()
    if "date" in type_name and "time" not in type_name and isinstance(val, str):
        return date.fromisoformat(val[:10])
    if "datetime" in type_name and isinstance(val, str):
        return datetime.fromisoformat(val.replace("Z", "+00:00"))
    return val


@api_router.post("/auth/login", response_model=LoginResponse, tags=["auth"])
def auth_login(payload: LoginRequest, db: Session = Depends(get_db)) -> LoginResponse:
    user = authenticate_user(db, payload.user_id, payload.pin)
    if user is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid user_id or pin",
        )
    token = create_access_token(
        {"sub": user.user_id, "role": user.role, "ward_id": user.ward_id}
    )
    return LoginResponse(
        access_token=token,
        role=Role(user.role),
        ward_id=user.ward_id,
    )


@api_router.post("/sync/push", response_model=SyncPushResponse, tags=["sync"])
def sync_push(
    payload: SyncPushRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> SyncPushResponse:
    accepted = 0
    conflicts: list[str] = []

    for rec in payload.records:
        model_cls, pk_field = _SYNC_MODEL_MAP[rec.table]
        # Enforce AWW ward boundary on pushed records if ward_id present
        rec_ward = rec.payload.get("ward_id")
        if current_user.role == "AWW" and rec_ward and rec_ward != current_user.ward_id:
            conflicts.append(rec.client_uuid)
            continue

        existing = db.query(model_cls).filter(model_cls.client_uuid == rec.client_uuid).first()
        if existing is None and pk_field in rec.payload:
            existing = db.query(model_cls).filter(getattr(model_cls, pk_field) == rec.payload[pk_field]).first()

        incoming_ts = _to_utc(rec.updated_at)
        if existing is not None:
            existing_ts = _to_utc(existing.updated_at)
            # LWW conflict resolution: higher version wins, tie-break on later UTC updated_at
            if rec.version < existing.version or (
                rec.version == existing.version and incoming_ts <= existing_ts
            ):
                conflicts.append(rec.client_uuid)
                continue
            for col in model_cls.__table__.columns:
                if col.name in rec.payload:
                    setattr(existing, col.name, _parse_payload_value(col.type, rec.payload[col.name]))
            existing.client_uuid = rec.client_uuid
            existing.version = rec.version
            existing.updated_at = incoming_ts
            existing.deleted_at = _to_utc(rec.deleted_at) if rec.deleted_at else None
            accepted += 1
        else:
            kwargs: dict[str, Any] = {}
            for col in model_cls.__table__.columns:
                if col.name in rec.payload:
                    kwargs[col.name] = _parse_payload_value(col.type, rec.payload[col.name])
            kwargs["client_uuid"] = rec.client_uuid
            kwargs["version"] = rec.version
            kwargs["updated_at"] = incoming_ts
            kwargs["deleted_at"] = _to_utc(rec.deleted_at) if rec.deleted_at else None
            db.add(model_cls(**kwargs))
            accepted += 1

    db.commit()
    return SyncPushResponse(
        accepted=accepted,
        conflicts=conflicts,
        server_ts=datetime.now(timezone.utc),
    )


@api_router.get("/sync/pull", response_model=SyncPullResponse, tags=["sync"])
def sync_pull(
    since: Optional[datetime] = Query(default=None),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> SyncPullResponse:
    records: list[SyncRecord] = []
    since_utc = _to_utc(since) if since else None

    for table_name, (model_cls, _) in _SYNC_MODEL_MAP.items():
        q = db.query(model_cls)
        if since_utc is not None:
            q = q.filter(model_cls.updated_at > since_utc)
        if current_user.role == "AWW" and hasattr(model_cls, "ward_id"):
            q = q.filter(model_cls.ward_id == current_user.ward_id)
        for row in q.all():
            row_payload: dict[str, Any] = {}
            for col in model_cls.__table__.columns:
                if col.name in {"client_uuid", "updated_at", "version", "deleted_at"}:
                    continue
                val = getattr(row, col.name)
                if isinstance(val, (date, datetime)):
                    val = val.isoformat()
                row_payload[col.name] = val
            records.append(
                SyncRecord(
                    table=table_name,  # type: ignore[arg-type]
                    client_uuid=row.client_uuid,
                    updated_at=_to_utc(row.updated_at),
                    version=row.version,
                    deleted_at=_to_utc(row.deleted_at) if row.deleted_at else None,
                    payload=row_payload,
                )
            )

    return SyncPullResponse(
        since=since,
        records=records,
        server_ts=datetime.now(timezone.utc),
    )


@api_router.get("/children", response_model=list[ChildRead], tags=["children"])
def list_children(
    ward_id: Optional[str] = Query(default=None),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[ChildRead]:
    scoped_ward = enforce_ward_scope(current_user, ward_id)
    q = db.query(Child).filter(Child.deleted_at.is_(None))
    if scoped_ward:
        q = q.filter(Child.ward_id == scoped_ward)
    rows = q.order_by(Child.child_id.asc()).all()
    return [ChildRead.model_validate(r) for r in rows]


@api_router.post(
    "/children",
    response_model=ChildRead,
    status_code=status.HTTP_201_CREATED,
    tags=["children"],
)
def create_child(
    payload: ChildCreate,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> ChildRead:
    enforce_ward_scope(current_user, payload.ward_id)
    if db.get(Child, payload.child_id) is not None:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Child already exists")

    now_utc = datetime.now(timezone.utc)
    child = Child(
        **payload.model_dump(),
        enrolled_at=now_utc,
        status="ACTIVE",
        client_uuid=str(uuid.uuid4()),
        updated_at=now_utc,
        version=1,
    )
    db.add(child)
    db.commit()
    db.refresh(child)
    return ChildRead.model_validate(child)


@api_router.post(
    "/measurements",
    response_model=MeasurementRead,
    status_code=status.HTTP_201_CREATED,
    tags=["measurements"],
)
def create_measurement(
    payload: MeasurementCreate,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> MeasurementRead:
    child = db.get(Child, payload.child_id)
    if child is None or child.deleted_at is not None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Child not found")
    enforce_ward_scope(current_user, child.ward_id)

    now_utc = datetime.now(timezone.utc)
    wt = round(payload.weight_kg, 1)
    ht = round(payload.len_ht_cm, 1)
    muac = round(payload.muac_cm, 1) if payload.muac_cm is not None else None

    l0 = check_measurement_l0(
        db=db,
        child_id=payload.child_id,
        entered_by=current_user.user_id,
        age_days=payload.age_days,
        weight_kg=wt,
        len_ht_cm=ht,
        muac_cm=muac,
        now_utc=now_utc,
    )
    if l0.has_blocking:
        raise HTTPException(
            status_code=422,
            detail={"flags": l0.flags, "errors_hi": l0.blocking_errors},
        )
    if l0.requires_confirmation and not payload.confirm_override:
        raise HTTPException(
            status_code=422,
            detail={
                "requires_confirmation": True,
                "flags": l0.flags,
                "warnings_hi": l0.guardian_warnings,
            },
        )

    scored = score_measurement_who(
        weight_kg=wt,
        len_ht_cm=ht,
        sex=child.sex,
        age_days=payload.age_days,
        meas_type=payload.meas_type.value,
        muac_cm=muac,
        oedema=payload.oedema,
    )
    meas = Measurement(
        meas_id=payload.meas_id,
        child_id=payload.child_id,
        ward_id=child.ward_id,
        date=payload.date,
        measured_at=now_utc,
        age_days=payload.age_days,
        age_months=round(payload.age_days / 30.4375, 1),
        weight_kg=wt,
        len_ht_cm=ht,
        meas_type=payload.meas_type.value,
        muac_cm=muac,
        oedema=payload.oedema,
        z_wfh=scored["z_wfh"],
        z_wfa=scored["z_wfa"],
        z_hfa=scored["z_hfa"],
        z_muac=scored["z_muac"],
        l1_class=scored["l1_class"],
        is_scripted=child.is_scripted,
        is_practice=child.is_practice,
        client_uuid=str(uuid.uuid4()),
        updated_at=now_utc,
        version=1,
    )
    db.add(meas)
    db.flush()

    guardian_notes = l0.guardian_warnings + l0.dq_audit_flags
    db.add(
        MeasurementAudit(
            meas_id=meas.meas_id,
            entered_by=current_user.user_id,
            entered_at=now_utc,
            entry_method=payload.entry_method.value,
            device_id=payload.device_id,
            edited_from=payload.edited_from,
            guardian_msg="; ".join(guardian_notes) if guardian_notes else None,
            accepted=True,
        )
    )
    evaluate_child_risk(db, child.child_id, payload.date, persist=True)
    db.commit()
    db.refresh(meas)

    out = MeasurementRead.model_validate(meas)
    out.dq_flags = l0.flags
    out.guardian_warnings = l0.guardian_warnings
    return out


@api_router.post(
    "/voice/extract",
    response_model=VoiceMeasurementExtraction,
    tags=["voice"],
)
def extract_voice(
    payload: VoiceExtractRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> VoiceMeasurementExtraction:
    return extract_voice_measurement(
        db=db,
        user_id=current_user.user_id,
        transcript_hi=payload.transcript_hi,
        asr_conf=payload.asr_conf,
    )


@api_router.post(
    "/risk/evaluate",
    response_model=RiskEvaluateResponse,
    tags=["risk"],
)
def evaluate_risk(
    payload: RiskEvaluateRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> RiskEvaluateResponse:
    child = db.get(Child, payload.child_id)
    if child is None or child.deleted_at is not None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Child not found")
    enforce_ward_scope(current_user, child.ward_id)

    risk_obj, reason_objs = evaluate_child_risk(db, payload.child_id, payload.asof, persist=True)
    db.commit()
    return RiskEvaluateResponse(
        risk=RiskRead.model_validate(risk_obj),
        reasons=[RiskReasonRead.model_validate(r) for r in reason_objs],
    )


@api_router.get("/actions", response_model=list[ActionRead], tags=["actions"])
def list_actions(
    ward_id: Optional[str] = Query(default=None),
    asof: Optional[date] = Query(default=None),
    status_filter: Optional[ActionStatus] = Query(default=None, alias="status"),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[ActionRead]:
    scoped_ward = enforce_ward_scope(current_user, ward_id)
    if escalate_overdue_red_actions(db, asof=asof):
        db.commit()

    q = db.query(Action).join(Child, Action.child_id == Child.child_id).filter(Action.deleted_at.is_(None))
    if scoped_ward:
        q = q.filter(Child.ward_id == scoped_ward)
    if status_filter is not None:
        q = q.filter(Action.status == status_filter.value)
    if asof and status_filter != ActionStatus.ESCALATED:
        q = q.filter(Action.due >= asof)
    rows = q.order_by(Action.due.asc()).all()
    return [ActionRead.model_validate(r) for r in rows]


@api_router.post(
    "/action/{action_id}/done",
    response_model=ActionRead,
    tags=["actions"],
)
def complete_action(
    action_id: str,
    payload: Optional[ActionDoneRequest] = Body(default=None),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> ActionRead:
    action = db.get(Action, action_id)
    if action is None or action.deleted_at is not None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Action not found")

    child = db.get(Child, action.child_id)
    if child is not None:
        enforce_ward_scope(current_user, child.ward_id)

    mark_action_done(db, action, ward_id=child.ward_id if child else None)
    db.commit()
    db.refresh(action)
    return ActionRead.model_validate(action)


@api_router.post(
    "/actions/escalate",
    response_model=list[ActionRead],
    tags=["actions"],
)
def trigger_escalation(
    asof: Optional[date] = Query(default=None),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[ActionRead]:
    escalated = escalate_overdue_red_actions(db, asof=asof)
    if escalated:
        db.commit()
    if current_user.role == "AWW":
        ward_child_ids = {
            c.child_id
            for c in db.query(Child.child_id).filter(Child.ward_id == current_user.ward_id).all()
        }
        escalated = [a for a in escalated if a.child_id in ward_child_ids]
    return [ActionRead.model_validate(a) for a in escalated]


@api_router.get("/referrals", response_model=list[ReferralRead], tags=["referrals"])
def list_referrals(
    ward_id: Optional[str] = Query(default=None),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[ReferralRead]:
    scoped_ward = enforce_ward_scope(current_user, ward_id)
    q = db.query(Referral).filter(Referral.deleted_at.is_(None))
    if scoped_ward:
        q = q.filter(Referral.ward_id == scoped_ward)
    rows = q.order_by(Referral.created.desc()).all()
    return [ReferralRead.model_validate(r) for r in rows]


@api_router.get(
    "/supervisor/wards",
    response_model=list[WardMetricsWeeklyRead],
    tags=["supervisor"],
)
def list_supervisor_wards(
    week: Optional[str] = Query(default=None),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[WardMetricsWeeklyRead]:
    if current_user.role == "AWW":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Supervisor endpoint requires MUKHYA_SEVIKA or ADMIN role",
        )
    q = db.query(WardMetricsWeekly)
    if week:
        q = q.filter(WardMetricsWeekly.week == week)
    rows = q.order_by(WardMetricsWeekly.ward_id.asc()).all()
    return [WardMetricsWeeklyRead.model_validate(r) for r in rows]
