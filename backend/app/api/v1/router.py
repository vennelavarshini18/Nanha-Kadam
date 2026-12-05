"""FastAPI v1 endpoints for auth, sync, children, measurements, voice, risk, actions, referrals, and supervisor."""

from __future__ import annotations

import html
import uuid
from datetime import date, datetime, timezone
from typing import Optional, Any

from fastapi import APIRouter, Body, Depends, HTTPException, Query, status
from fastapi.responses import HTMLResponse
from sqlalchemy.orm import Session

from app.models.core import (
    Action,
    AshaNote,
    Attendance,
    Child,
    Facility,
    Illness,
    Immunisation,
    Measurement,
    MeasurementAudit,
    Referral,
    Risk,
    RiskReason,
    Thr,
    User,
    Visit,
)
from app.models.derived import WardMetricsWeekly
from app.models.enums import ActionStatus, ReferralStatus, Role
from app.models.hero import ReferralEvent
from app.schemas import (
    ActionDoneRequest,
    ActionRead,
    AshaNoteRead,
    AttendanceRead,
    ChildCreate,
    ChildRead,
    ChildTimelineResponse,
    IllnessRead,
    ImmunisationRead,
    LoginRequest,
    LoginResponse,
    MeasurementCreate,
    MeasurementRead,
    QueueItemRead,
    ReferralCreate,
    ReferralRead,
    ReferralStatusUpdate,
    RiskEvaluateRequest,
    RiskEvaluateResponse,
    RiskRead,
    RiskReasonRead,
    ScheduledWeighingRead,
    SyncPullResponse,
    SyncPushRequest,
    SyncPushResponse,
    SyncRecord,
    ThrRead,
    TimelineEvent,
    VoiceExtractRequest,
    VoiceMeasurementExtraction,
    WardMetricsWeeklyRead,
    WardQueueResponse,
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


def _parse_thr_period_date(period: str) -> date:
    try:
        if len(period) == 7 and period[4] == "-":
            return date.fromisoformat(f"{period}-01")
        return date.fromisoformat(period[:10])
    except ValueError:
        return date.min


@api_router.get(
    "/child/{child_id}",
    response_model=ChildTimelineResponse,
    tags=["children"],
)
def get_child_timeline(
    child_id: str,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> ChildTimelineResponse:
    child = db.get(Child, child_id)
    if child is None or child.deleted_at is not None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Child not found")
    enforce_ward_scope(current_user, child.ward_id)

    measurements = (
        db.query(Measurement)
        .filter(Measurement.child_id == child_id, Measurement.deleted_at.is_(None))
        .order_by(Measurement.date.desc(), Measurement.measured_at.desc())
        .all()
    )
    attendance = (
        db.query(Attendance)
        .filter(Attendance.child_id == child_id, Attendance.deleted_at.is_(None))
        .order_by(Attendance.date.desc())
        .all()
    )
    thr_rows = (
        db.query(Thr)
        .filter(Thr.child_id == child_id)
        .order_by(Thr.period.desc())
        .all()
    )
    illness_rows = (
        db.query(Illness)
        .filter(Illness.child_id == child_id, Illness.deleted_at.is_(None))
        .order_by(Illness.start.desc())
        .all()
    )
    immunisation_rows = (
        db.query(Immunisation)
        .filter(Immunisation.child_id == child_id, Immunisation.deleted_at.is_(None))
        .order_by(Immunisation.due.desc())
        .all()
    )
    asha_notes = (
        db.query(AshaNote)
        .filter(AshaNote.child_id == child_id, AshaNote.deleted_at.is_(None))
        .order_by(AshaNote.date.desc())
        .all()
    )
    current_risk = (
        db.query(Risk)
        .filter(Risk.child_id == child_id)
        .order_by(Risk.asof.desc())
        .first()
    )
    risk_reasons: list[RiskReason] = []
    if current_risk is not None:
        risk_reasons = (
            db.query(RiskReason)
            .filter(RiskReason.child_id == child_id, RiskReason.asof == current_risk.asof)
            .order_by(RiskReason.contribution.desc())
            .all()
        )
    active_action = (
        db.query(Action)
        .filter(
            Action.child_id == child_id,
            Action.deleted_at.is_(None),
            Action.status.in_([ActionStatus.OPEN.value, ActionStatus.ESCALATED.value]),
        )
        .order_by(Action.created.desc())
        .first()
    )

    timeline: list[TimelineEvent] = []
    for m in measurements:
        timeline.append(
            TimelineEvent(
                event_type="MEASUREMENT",
                event_date=m.date,
                event_id=m.meas_id,
                summary=f"{m.weight_kg} kg, {m.len_ht_cm} cm ({m.l1_class or 'UNSCORED'})",
                details={
                    "weight_kg": m.weight_kg,
                    "len_ht_cm": m.len_ht_cm,
                    "muac_cm": m.muac_cm,
                    "z_wfh": m.z_wfh,
                    "l1_class": m.l1_class,
                    "tier": m.tier,
                },
            )
        )
    for a in attendance:
        timeline.append(
            TimelineEvent(
                event_type="ATTENDANCE",
                event_date=a.date,
                event_id=a.attendance_id or f"att_{a.child_id}_{a.date.isoformat()}",
                summary="Present" if a.present else "Absent",
                details={"present": a.present, "hcm_taken": a.hcm_taken, "lethargic": a.lethargic},
            )
        )
    for t in thr_rows:
        t_date = t.collected_on or _parse_thr_period_date(t.period)
        timeline.append(
            TimelineEvent(
                event_type="THR",
                event_date=t_date,
                event_id=t.thr_id or f"thr_{t.child_id}_{t.period}",
                summary=f"THR {t.period}: {'Collected' if t.collected else (t.miss_reason or 'Missed')}",
                details={
                    "period": t.period,
                    "collected": t.collected,
                    "packets_given": t.packets_given,
                    "miss_reason": t.miss_reason,
                },
            )
        )
    for ill in illness_rows:
        timeline.append(
            TimelineEvent(
                event_type="ILLNESS",
                event_date=ill.start,
                event_id=ill.ill_id,
                summary=f"{ill.type} ({ill.severity})",
                details={"type": ill.type, "severity": ill.severity, "treated": ill.treated, "end": ill.end.isoformat() if ill.end else None},
            )
        )
    for imm in immunisation_rows:
        timeline.append(
            TimelineEvent(
                event_type="IMMUNISATION",
                event_date=imm.given or imm.due,
                event_id=imm.imm_id or f"imm_{imm.child_id}_{imm.vaccine}",
                summary=f"{imm.vaccine}: {imm.status}",
                details={"vaccine": imm.vaccine, "status": imm.status, "due": imm.due.isoformat(), "given": imm.given.isoformat() if imm.given else None},
            )
        )
    for note in asha_notes:
        timeline.append(
            TimelineEvent(
                event_type="ASHA_NOTE",
                event_date=note.date,
                event_id=note.note_id,
                summary=note.text_hi,
                details={"author": note.author, "note_type": note.note_type, "tags": note.tags},
            )
        )
    if active_action is not None:
        timeline.append(
            TimelineEvent(
                event_type="ACTION",
                event_date=active_action.created.date(),
                event_id=active_action.action_id,
                summary=f"{active_action.tier}: {active_action.action_code} ({active_action.status})",
                details={"tier": active_action.tier, "status": active_action.status, "due": active_action.due.isoformat()},
            )
        )

    timeline.sort(key=lambda ev: ev.event_date, reverse=True)

    return ChildTimelineResponse(
        child=ChildRead.model_validate(child),
        measurements=[MeasurementRead.model_validate(m) for m in measurements],
        attendance=[AttendanceRead.model_validate(a) for a in attendance],
        thr=[ThrRead.model_validate(t) for t in thr_rows],
        illness=[IllnessRead.model_validate(i) for i in illness_rows],
        immunisation=[ImmunisationRead.model_validate(im) for im in immunisation_rows],
        asha_notes=[AshaNoteRead.model_validate(n) for n in asha_notes],
        current_risk=RiskRead.model_validate(current_risk) if current_risk is not None else None,
        risk_reasons=[RiskReasonRead.model_validate(r) for r in risk_reasons],
        active_action=ActionRead.model_validate(active_action) if active_action is not None else None,
        timeline=timeline,
    )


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


@api_router.post(
    "/referral",
    response_model=ReferralRead,
    status_code=status.HTTP_201_CREATED,
    tags=["referrals"],
)
def create_referral(
    payload: ReferralCreate,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> ReferralRead:
    child = db.get(Child, payload.child_id)
    if child is None or child.deleted_at is not None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Child not found")
    enforce_ward_scope(current_user, child.ward_id)

    now_utc = datetime.now(timezone.utc)
    ref_id = f"ref_{uuid.uuid4().hex[:10]}"
    ref = Referral(
        ref_id=ref_id,
        child_id=child.child_id,
        ward_id=child.ward_id,
        facility_id=payload.facility_id,
        created=now_utc,
        criteria=payload.criteria,
        status=payload.status.value,
        client_uuid=str(uuid.uuid4()),
        updated_at=now_utc,
        version=1,
    )
    db.add(ref)
    db.flush()
    db.add(
        ReferralEvent(
            event_id=f"rev_{uuid.uuid4().hex[:10]}",
            ref_id=ref_id,
            ts=now_utc,
            status=payload.status.value,
            actor=current_user.user_id,
        )
    )
    db.commit()
    db.refresh(ref)
    return ReferralRead.model_validate(ref)


@api_router.patch(
    "/referral/{ref_id}/status",
    response_model=ReferralRead,
    tags=["referrals"],
)
def update_referral_status(
    ref_id: str,
    payload: ReferralStatusUpdate,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> ReferralRead:
    ref = db.get(Referral, ref_id)
    if ref is None or ref.deleted_at is not None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Referral not found")
    enforce_ward_scope(current_user, ref.ward_id)

    now_utc = datetime.now(timezone.utc)
    ref.status = payload.status.value
    if payload.admitted_on is not None:
        ref.admitted_on = payload.admitted_on
    elif payload.status == ReferralStatus.ADMITTED and ref.admitted_on is None:
        ref.admitted_on = now_utc.date()

    if payload.discharged_on is not None:
        ref.discharged_on = payload.discharged_on
    elif payload.status == ReferralStatus.DISCHARGED and ref.discharged_on is None:
        ref.discharged_on = now_utc.date()

    ref.version += 1
    ref.updated_at = now_utc
    db.add(
        ReferralEvent(
            event_id=f"rev_{uuid.uuid4().hex[:10]}",
            ref_id=ref.ref_id,
            ts=now_utc,
            status=payload.status.value,
            actor=current_user.user_id,
        )
    )
    db.commit()
    db.refresh(ref)
    return ReferralRead.model_validate(ref)


@api_router.get(
    "/referral/{ref_id}/slip",
    response_class=HTMLResponse,
    tags=["referrals"],
)
def get_referral_slip(
    ref_id: str,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> HTMLResponse:
    ref = db.get(Referral, ref_id)
    if ref is None or ref.deleted_at is not None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Referral not found")
    enforce_ward_scope(current_user, ref.ward_id)

    child = db.get(Child, ref.child_id)
    facility = db.get(Facility, ref.facility_id) if ref.facility_id else None
    latest_meas = (
        db.query(Measurement)
        .filter(Measurement.child_id == ref.child_id, Measurement.deleted_at.is_(None))
        .order_by(Measurement.date.desc())
        .first()
    )

    child_name = html.escape((child.name_hi or child.name or ref.child_id) if child else ref.child_id)
    sex_hi = "बालिका" if (child and child.sex == "F") else "बालक"
    age_m = round(max(0, (ref.created.date() - child.dob).days) / 30.4375, 1) if child else 0
    fac_name = html.escape((facility.name_hi or facility.name) if facility else "जिला पोषण पुनर्वास केंद्र (NRC)")
    meas_line = (
        f"वजन: {latest_meas.weight_kg} किग्रा | लंबाई/ऊंचाई: {latest_meas.len_ht_cm} सेमी"
        + (f" | MUAC: {latest_meas.muac_cm} सेमी" if latest_meas.muac_cm is not None else "")
        + (f" | WHZ: {latest_meas.z_wfh}" if latest_meas.z_wfh is not None else "")
        if latest_meas
        else "नवीनतम माप उपलब्ध नहीं"
    )
    status_hi_map = {
        "GENERATED": "पर्ची तैयार",
        "SENT": "भेजा गया",
        "ADMITTED": "भर्ती",
        "DISCHARGED": "छुट्टी",
    }
    status_hi = status_hi_map.get(ref.status, ref.status)

    page = f"""<!doctype html>
<html lang="hi">
<head>
  <meta charset="utf-8" />
  <title>NRC रेफरल पर्ची — {child_name}</title>
  <style>
    body {{ font-family: 'Noto Sans Devanagari', sans-serif; max-width: 680px; margin: 24px auto; padding: 16px; color: #1f2937; }}
    .slip {{ border: 2px solid #991b1b; border-radius: 12px; padding: 20px; }}
    h1 {{ margin: 0 0 6px; color: #991b1b; font-size: 22px; }}
    .meta {{ color: #4b5563; font-size: 14px; margin-bottom: 16px; }}
    .row {{ margin: 10px 0; font-size: 16px; }}
    .badge {{ display: inline-block; padding: 4px 10px; border-radius: 999px; background: #fee2e2; color: #991b1b; font-weight: 600; }}
    @media print {{ .no-print {{ display: none; }} }}
  </style>
</head>
<body>
  <div class="slip">
    <h1>नन्हा कदम — पोषण पुनर्वास केंद्र (NRC) रेफरल पर्ची</h1>
    <div class="meta">रेफरल आईडी: {html.escape(ref.ref_id)} · दिनांक: {ref.created.date().isoformat()} · स्थिति: <span class="badge">{status_hi}</span></div>
    <div class="row"><strong>बच्चे का नाम:</strong> {child_name} ({sex_hi}, {age_m} माह)</div>
    <div class="row"><strong>वार्ड:</strong> {html.escape(ref.ward_id or "-")}</div>
    <div class="row"><strong>रेफरल केंद्र:</strong> {fac_name}</div>
    <div class="row"><strong>माप विवरण:</strong> {html.escape(meas_line)}</div>
    <div class="row"><strong>रेफरल कारण:</strong> {html.escape(ref.criteria)}</div>
    <div class="row" style="margin-top:16px; font-size:14px; color:#374151;">
      NRC में 14 दिन का विशेष इलाज, पोषण और माँ के रहने-खाने की निःशुल्क सुविधा उपलब्ध है।
    </div>
    <div class="no-print" style="margin-top:16px;">
      <button onclick="window.print()" style="padding:10px 18px; font-size:15px; cursor:pointer;">प्रिंट / PDF सहेजें</button>
    </div>
  </div>
</body>
</html>"""
    return HTMLResponse(content=page, status_code=200)


@api_router.get(
    "/ward/{ward_id}/queue",
    response_model=WardQueueResponse,
    tags=["queue"],
)
def get_ward_queue(
    ward_id: str,
    asof: Optional[date] = Query(default=None),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> WardQueueResponse:
    scoped_ward = enforce_ward_scope(current_user, ward_id) or ward_id
    eval_date = asof or date(2026, 10, 15)

    children = (
        db.query(Child)
        .filter(
            Child.ward_id == scoped_ward,
            Child.deleted_at.is_(None),
            Child.is_practice.is_(False),
        )
        .all()
    )
    child_map = {c.child_id: c for c in children}
    cids = list(child_map.keys())

    # Latest risk per child in ward
    risk_rows = (
        db.query(Risk)
        .filter(Risk.child_id.in_(cids))
        .order_by(Risk.asof.desc())
        .all()
        if cids
        else []
    )
    latest_risk: dict[str, Risk] = {}
    for r in risk_rows:
        if r.child_id not in latest_risk:
            latest_risk[r.child_id] = r

    # Open actions ordered RED -> YELLOW -> GREEN, then earliest due
    tier_rank = {"RED": 0, "YELLOW": 1, "GREEN": 2}
    open_actions = (
        db.query(Action)
        .filter(
            Action.child_id.in_(cids),
            Action.deleted_at.is_(None),
            Action.status == "OPEN",
        )
        .all()
        if cids
        else []
    )
    open_actions.sort(key=lambda a: (tier_rank.get(a.tier, 2), a.due, a.action_id))

    queue_items: list[QueueItemRead] = []
    for a in open_actions:
        ch = child_map[a.child_id]
        r_obj = latest_risk.get(a.child_id)
        age_m = round(max(0, (eval_date - ch.dob).days) / 30.4375, 1)
        queue_items.append(
            QueueItemRead(
                action_id=a.action_id,
                child_id=ch.child_id,
                child_name=ch.name,
                child_name_hi=ch.name_hi,
                age_months=age_m,
                tier=a.tier,
                l1_class=r_obj.l1_class if r_obj else "NORMAL",
                l2_flags=r_obj.l2_flags if r_obj else [],
                action_code=a.action_code,
                trigger=a.trigger,
                due=a.due,
                status=a.status,
                overdue=a.due < eval_date,
            )
        )

    top_actions = queue_items[:3]
    overdue_followups = [q for q in queue_items if q.overdue]

    # Scheduled weighings: non-scripted children not measured within 25 days of eval_date
    meas_rows = (
        db.query(Measurement)
        .filter(
            Measurement.child_id.in_(cids),
            Measurement.deleted_at.is_(None),
            Measurement.date <= eval_date,
        )
        .order_by(Measurement.date.desc())
        .all()
        if cids
        else []
    )
    last_meas_date: dict[str, date] = {}
    for m in meas_rows:
        if m.child_id not in last_meas_date:
            last_meas_date[m.child_id] = m.date

    scheduled_weighings: list[ScheduledWeighingRead] = []
    for ch in children:
        if ch.is_scripted:
            continue
        last_dt = last_meas_date.get(ch.child_id)
        days_since = (eval_date - last_dt).days if last_dt else 999
        if days_since >= 25:
            age_m = round(max(0, (eval_date - ch.dob).days) / 30.4375, 1)
            scheduled_weighings.append(
                ScheduledWeighingRead(
                    child_id=ch.child_id,
                    child_name=ch.name,
                    child_name_hi=ch.name_hi,
                    age_months=age_m,
                    last_measured_on=last_dt,
                    days_since_last=days_since,
                )
            )
    scheduled_weighings.sort(key=lambda s: (-s.days_since_last, s.child_id))

    return WardQueueResponse(
        ward_id=scoped_ward,
        asof=eval_date,
        top_actions=top_actions,
        overdue_followups=overdue_followups,
        scheduled_weighings=scheduled_weighings,
    )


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
