"""FastAPI v1 endpoints for auth, sync, children, measurements, voice, risk, actions, referrals, and supervisor."""

from __future__ import annotations

import html
import json
import os
from pathlib import Path
import uuid
from uuid import UUID
from datetime import date, datetime, timedelta, timezone
from typing import Optional, Any

from fastapi import APIRouter, BackgroundTasks, Body, Depends, HTTPException, Query, Request, Response, status
from fastapi.responses import HTMLResponse
from pydantic import ValidationError
from sqlalchemy import text
from sqlalchemy.orm import Session
from sqlalchemy.orm.attributes import flag_modified
from app.services.referrals import REFERRAL_CONTEXTS, referral_status_allowed
from app.services.ward_audit import IST as AUDIT_IST, build_ward_audit

from app.models.core import (
    Action,
    FollowupEvent,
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
    SupplyReport,
    Thr,
    TrainingProgress,
    User,
    VhsndSession,
    VhsndWeightCheck,
    Visit,
    Ward,
)
from app.models.derived import DqEvent, WardMetricsWeekly
from app.models.enums import ActionStatus, DqEventType, ImmunisationStatus, ReferralStatus, Role, Tier
from app.models.hero import CounsellingPlay, ReferralEvent, RiskSnapshotWeekly
from app.schemas.entities import AuthSession, PinChangeRequest
from app.schemas.data_integrity import DataIntegrityWarning, WardIntegrityReview
from app.schemas.supervisor import (
    ClusterAskRequest,
    ClusterInvestigateResponse,
    ClusterSignalStatusItem,
)
from app.schemas.vhsnd import VhsndWeightCheckWrite
from app.services.followup_agent import accept_event, plan_case, review_cases
from app.schemas import (
    ActionDoneRequest,
    ActionRead,
    AshaNoteRead,
    AttendanceActivityRequest,
    AttendanceActivityResponse,
    AttendanceRead,
    AwwReadinessItem,
    ChildCreate,
    ChildRead,
    ChildTimelineResponse,
    ChildVaccinesResponse,
    DemoResetResponse,
    DqEventRead,
    DqResolveRequest,
    GroundedActionAdviceRead,
    GuidelineSnippetRead,
    IllnessRead,
    ImmunisationRead,
    ImpactVerifyRequest,
    LoginRequest,
    LoginResponse,
    MeasurementCreate,
    MeasurementRead,
    PoochhiyeHealthResponse,
    PoochhiyeQaRequest,
    PoochhiyeQaResponse,
    QueueItemRead,
    ReferralCreate,
    ReferralRead,
    ReferralStatusUpdate,
    RiskEvaluateRequest,
    RiskEvaluateResponse,
    RiskRead,
    RiskReasonRead,
    SameMinuteBulkItem,
    ScheduledWeighingRead,
    ShrinkingHeightItem,
    SupervisorDqResponse,
    SupervisorImpactResponse,
    SupervisorReadinessResponse,
    SupervisorSummaryResponse,
    SupervisorThrCausesResponse,
    SupervisorThrResponse,
    SupervisorThrWardItem,
    SupervisorVisitWardItem,
    SupervisorVisitsSummaryResponse,
    SupplyReportCreate,
    SupplyReportRead,
    SyncPullResponse,
    SyncPushRequest,
    SyncPushResponse,
    SyncRecord,
    TerminalDigitHeapingItem,
    ThrRead,
    TierCounts,
    TimelineEvent,
    TrainingModuleItem,
    VaccineMarkRequest,
    VaccineScheduleItemRead,
    VhsndDueResponse,
    VhsndSessionCloseRequest,
    VhsndSessionCloseResponse,
    VhsndSessionCreate,
    VhsndSessionRead,
    VoiceExtractRequest,
    VoiceMeasurementExtraction,
    WardMetricsWeeklyRead,
    WardQueueResponse,
    WhatIfRequest,
    WhatIfResponse,
    WorkerImpactRead,
    WorkerReadinessMeResponse,
)
from app.services.auth import (
    authenticate_user,
    create_access_token,
    create_offline_access,
    enforce_ward_scope,
    get_current_user,
    get_db,
    is_demo_mode_enabled,
    set_user_pin,
)
from app.services.dq_detectors import is_live_vhsnd_measurement, run_dq_detectors
from app.services.features import is_feature_enabled, require_feature
from app.services.impact import (
    compute_ward_impact,
    draft_worker_praise,
    list_supervisor_impacts,
    verify_ward_impact,
)
from app.services.impact_story import IST as IMPACT_STORY_TZ, ward_impact_story
from app.services.data_integrity import india_timestamp
from app.services.ward_integrity import ward_integrity_review
from app.services.l0_guardian import check_measurement_l0
from app.services.poochhiye_ward import ward_database_health
from app.services.rag import answer_poochhiye, get_grounded_action_advice, guideline_kb_chunk_count, retrieve_guidelines
from app.services.readiness import (
    ENCOURAGEMENT_EN,
    ENCOURAGEMENT_HI,
    PRACTICE_CASE_IDS,
    evaluate_and_persist_readiness,
)
from app.services.risk_engine import (
    escalate_overdue_red_actions,
    evaluate_child_risk,
    mark_action_done,
    score_measurement_who,
)
from app.services.seed_db import seed_database_from_village
from app.services.thr_causes import compute_thr_causes
from app.services.vaccines import evaluate_child_schedule, load_uip_schedule
from app.services.vhsnd import build_vhsnd_due_list
from app.services.voice_extractor import extract_voice_measurement
from app.services.whatif import compute_whatif_simulation
from app.api.v1.field_assist import field_router
from app.models.followups import VisitFollowupEvent
from app.services.followups import accept_followup_event
from app.models.core import Household, HouseholdLocationUpdate
from app.services.registration import (
    ACTIVE_CHILD, RECEIPT_MODELS, LocationInput, MigrationInput, OnboardingInput,
    mark_migrated, model_row, onboard_child, receipt_lock, scoped_row, update_location,
)

from app.api.v1.thr_lifecycle import router as thr_router
from app.models.thr_lifecycle import ThrCallback, ThrStockLedger
from app.schemas.thr_lifecycle import CallbackSyncOutcome, StockReceipt, StockoutInput, ThrPickup
from app.services.thr_lifecycle import declare_stockout, record_pickup, resolve_callback, stock_receipt

api_router = APIRouter()
api_router.include_router(field_router)
api_router.include_router(thr_router)

_SYNC_MODEL_MAP: dict[str, tuple[Any, str]] = {
    "households": (Household, "household_id"),
    "thr_stock_ledger": (ThrStockLedger, "id"),
    "thr_callbacks": (ThrCallback, "id"),
    "household_location_updates": (HouseholdLocationUpdate, "event_id"),
    "children": (Child, "child_id"),
    "measurements": (Measurement, "meas_id"),
    "attendance": (Attendance, "attendance_id"),
    "illness": (Illness, "ill_id"),
    "immunisation": (Immunisation, "imm_id"),
    "visits": (Visit, "visit_id"),
    "asha_notes": (AshaNote, "note_id"),
    "actions": (Action, "action_id"),
    "referrals": (Referral, "ref_id"),
    "vhsnd_session": (VhsndSession, "session_id"),
    "vhsnd_weight_checks": (VhsndWeightCheck, "session_id"),
    "followup_events": (FollowupEvent, "event_id"),
    "supply_reports": (SupplyReport, "report_id"),
    "visit_followup_events": (VisitFollowupEvent, "event_id"),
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


def _auth_session(user: User) -> AuthSession:
    profile = {
        "user_id": user.user_id, "role": user.role, "ward_id": user.ward_id, "demo_mode": is_demo_mode_enabled(),
    }
    return AuthSession(**profile, offline_access=create_offline_access(profile))


@api_router.post("/auth/login", response_model=LoginResponse, tags=["auth"])
def auth_login(payload: LoginRequest, response: Response, db: Session = Depends(get_db)) -> LoginResponse:
    user = authenticate_user(db, payload.user_id, payload.pin)
    if user is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid user_id or pin",
        )
    token = create_access_token(
        {"sub": user.user_id, "role": user.role, "ward_id": user.ward_id}
    )
    response.headers["Cache-Control"] = "no-store"
    return LoginResponse(access_token=token, **_auth_session(user).model_dump())


@api_router.get("/auth/session", response_model=AuthSession, tags=["auth"])
def auth_session(response: Response, current_user: User = Depends(get_current_user)) -> AuthSession:
    response.headers["Cache-Control"] = "no-store"
    return _auth_session(current_user)


@api_router.post("/auth/pin", status_code=status.HTTP_204_NO_CONTENT, tags=["auth"])
def change_pin(
    payload: PinChangeRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> Response:
    if is_demo_mode_enabled():
        raise HTTPException(status_code=403, detail="Demo accounts cannot change their PIN")
    if authenticate_user(db, current_user.user_id, payload.current_pin) is None:
        raise HTTPException(status_code=400, detail="Incorrect current PIN")
    set_user_pin(db, current_user.user_id, payload.new_pin)
    db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@api_router.post("/sync/push", response_model=SyncPushResponse, tags=["sync"])
def sync_push(
    payload: SyncPushRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> SyncPushResponse:
    accepted = 0
    rejected_indices: list[int] = []
    rejection_reasons: dict[int, str] = {}
    risk_dates: dict[str, date] = {}
    audited_measurements: set[str] = set()
    measurement_writes: dict[str, tuple[Measurement, datetime]] = {}
    new_measurement_ids: dict[str, set[str]] = {}
    corrections: dict[str, date] = {}
    corrected_ids: set[str] = set()
    rejected_measurements: dict[str, Measurement] = {}
    newly_received = []
    if payload.records:
        receipt_lock(db)
    # Older clients paired each measurement with optimistic action closures at the same timestamp.
    measurement_attempts = {
        (record.payload["child_id"], _to_utc(record.updated_at))
        for record in payload.records
        if record.table == "measurements"
        and record.deleted_at is None
        and isinstance(record.payload.get("child_id"), str)
    }

    for index, rec in enumerate(payload.records):
        if rec.table in {"thr_stock_ledger", "thr_callbacks", "thr_pickups"}:
            try:
                with db.begin_nested():
                    if rec.deleted_at or str(UUID(rec.client_uuid)) != rec.client_uuid:
                        raise HTTPException(422, "Invalid THR record")
                    if rec.table == "thr_pickups":
                        if rec.version != 1:
                            raise HTTPException(409, "Pickup records are append-only")
                        item = ThrPickup.model_validate(rec.payload)
                        row = record_pickup(db, current_user, item)
                        risk_dates[row.child_id] = max(risk_dates.get(row.child_id, item.collected_on), item.collected_on)
                    elif rec.table == "thr_callbacks":
                        outcome = CallbackSyncOutcome.model_validate(rec.payload)
                        if outcome.expected_version is None or rec.version != outcome.expected_version + 1:
                            raise HTTPException(409, "Callback version is required")
                        resolve_callback(db, current_user, rec.client_uuid, outcome,
                                         ward_id=outcome.ward_id, month=outcome.cycle_month)
                    else:
                        if rec.version != 1:
                            raise HTTPException(409, "Stock records are append-only")
                        entry_type = rec.payload.get("entry_type")
                        if entry_type == "DISPATCH_RECEIVED":
                            stock_receipt(db, current_user, StockReceipt.model_validate(rec.payload), rec.client_uuid)
                        elif entry_type == "STOCKOUT_DECLARED":
                            declare_stockout(db, current_user, StockoutInput.model_validate(rec.payload), rec.client_uuid)
                        else:
                            raise HTTPException(422, "Distribution entries are generated from pickups")
                accepted += 1
            except HTTPException as exc:
                rejected_indices.append(index)
                rejection_reasons[index] = {403: "WARD_ACCESS", 404: "RECORD_MISSING", 409: "STALE_VERSION"}.get(
                    exc.status_code, "INVALID_VALUES",
                )
            except (ValidationError, ValueError):
                rejected_indices.append(index)
                rejection_reasons[index] = "INVALID_VALUES"
            continue
        if rec.table in {"child_onboarding", "child_enrollment_updates", "household_location_updates"}:
            try:
                with db.begin_nested():
                    if rec.deleted_at is not None:
                        raise HTTPException(422, "Registration changes cannot be deleted")
                    if rec.table == "child_onboarding":
                        command = OnboardingInput.model_validate(rec.payload)
                        if str(command.registration_id) != rec.client_uuid:
                            raise HTTPException(422, "Registration ID must match the sync ID")
                        onboard_child(db, current_user, command, _to_utc(rec.updated_at))
                    elif rec.table == "household_location_updates":
                        command = LocationInput.model_validate(rec.payload.get("change"))
                        if str(command.event_id) != rec.client_uuid:
                            raise HTTPException(422, "Location update ID must match the sync ID")
                        update_location(db, current_user, rec.payload.get("household_id"), command)
                    else:
                        mark_migrated(db, current_user, rec.payload.get("child_id"),
                                      MigrationInput.model_validate(rec.payload.get("change")))
                accepted += 1
            except HTTPException as exc:
                rejection_reasons[index] = {403: "WARD_ACCESS", 404: "RECORD_MISSING",
                                            409: "STALE_VERSION"}.get(exc.status_code, "INVALID_VALUES")
                rejected_indices.append(index)
            except ValidationError:
                rejection_reasons[index] = "INVALID_VALUES"
                rejected_indices.append(index)
            continue

        if rec.table == "households":
            rejected_indices.append(index)  # Household writes must go through registration or the audit workflow.
            continue

        if rec.table == "visit_followup_events":
            if accept_followup_event(db, current_user, rec):
                accepted += 1
            else:
                rejected_indices.append(index)
            continue

        if rec.table == "followup_events":
            if accept_event(db, current_user, rec):
                accepted += 1
            else:
                rejected_indices.append(index)
            continue

        if rec.table == "practice_case":
            case_id = str(rec.payload.get("case_id") or rec.payload.get("module") or "").strip()
            if case_id not in PRACTICE_CASE_IDS or current_user.role != Role.AWW.value:
                rejected_indices.append(index)
                continue
            passed = bool(rec.payload.get("passed", False))
            target_uid = current_user.user_id
            incoming_ts = _to_utc(rec.updated_at)
            existing_tp = (
                db.query(TrainingProgress)
                .filter(
                    TrainingProgress.user_id == target_uid,
                    TrainingProgress.module == case_id,
                    TrainingProgress.attempt == 1,
                )
                .first()
            )
            if existing_tp is None:
                db.add(
                    TrainingProgress(
                        user_id=target_uid,
                        module=case_id,
                        attempt=1,
                        training_id=f"trn_{target_uid}_{case_id}",
                        ward_id=current_user.ward_id,
                        module_name=case_id,
                        status="PASSED" if passed else "FAILED",
                        score=100.0 if passed else 0.0,
                        completed_on=incoming_ts,
                    )
                )
            else:
                existing_tp.status = "PASSED" if passed else "FAILED"
                existing_tp.score = 100.0 if passed else 0.0
                existing_tp.completed_on = incoming_ts
            db.flush()
            passed_modules = (
                db.query(TrainingProgress)
                .filter(
                    TrainingProgress.user_id == target_uid,
                    TrainingProgress.status == "PASSED",
                    TrainingProgress.module.in_(PRACTICE_CASE_IDS),
                )
                .count()
            )
            if passed_modules >= 8:
                current_user.abhyas_completed = True
                current_user.training_status = "COMPLETED"
                current_user.badge_on = True
            elif passed_modules > 0 and not current_user.abhyas_completed:
                current_user.training_status = "IN_PROGRESS"
            accepted += 1
            continue

        if rec.table == "counselling_plays":
            play_id = str(rec.payload.get("play_id") or rec.client_uuid).strip()
            child_id = str(rec.payload.get("child_id") or "").strip()
            audio_id = str(rec.payload.get("audio_id") or rec.payload.get("script_id") or "").strip()
            child_row = db.get(Child, child_id) if child_id else None
            if not child_row or not audio_id:
                rejected_indices.append(index)
                continue
            if current_user.role == Role.AWW.value and child_row.ward_id != current_user.ward_id:
                rejected_indices.append(index)
                continue
            play_ts = _to_utc(rec.updated_at)
            raw_ts = rec.payload.get("ts")
            if isinstance(raw_ts, str) and raw_ts:
                try:
                    play_ts = _to_utc(datetime.fromisoformat(raw_ts.replace("Z", "+00:00")))
                except ValueError:
                    pass
            completed_val = bool(rec.payload.get("completed", True))
            existing_play = db.get(CounsellingPlay, play_id)
            if existing_play is None:
                db.add(
                    CounsellingPlay(
                        play_id=play_id,
                        child_id=child_id,
                        audio_id=audio_id,
                        ts=play_ts,
                        completed=completed_val,
                    )
                )
            else:
                existing_play.audio_id = audio_id
                existing_play.ts = play_ts
                existing_play.completed = completed_val
            accepted += 1
            continue

        model_cls, pk_field = _SYNC_MODEL_MAP[rec.table]
        # Enforce AWW ward boundary on pushed records if ward_id present
        rec_ward = rec.payload.get("ward_id")
        if current_user.role == "AWW" and rec_ward and rec_ward != current_user.ward_id:
            rejection_reasons[index] = "WARD_ACCESS"
            rejected_indices.append(index)
            continue

        is_correction = rec.table == "measurements" and "correction_base_version" in rec.payload
        is_deletion = rec.table == "measurements" and "deletion_base_version" in rec.payload
        is_measurement_change = is_correction or is_deletion
        existing_query = db.query(model_cls)
        if rec.table == "actions" or is_measurement_change:
            existing_query = existing_query.with_for_update()
        existing = existing_query.filter(model_cls.client_uuid == rec.client_uuid).first()
        if existing is None and pk_field in rec.payload:
            existing = existing_query.filter(getattr(model_cls, pk_field) == rec.payload[pk_field]).first()
        if existing is None and rec.table in {"attendance", "immunisation"}:
            key_name = "date" if rec.table == "attendance" else "vaccine"
            if rec.payload.get("child_id") and rec.payload.get(key_name):
                key_value = _parse_payload_value(model_cls.__table__.c[key_name].type, rec.payload[key_name])
                existing = db.get(model_cls, (rec.payload["child_id"], key_value))

        incoming_ts = _to_utc(rec.updated_at)
        data = dict(rec.payload)
        data.pop("received_at", None)
        if rec.table == "supply_reports" and (
            data.get("status") == "ESCALATED" or getattr(existing, "status", None) == "ESCALATED"
        ):
            if (
                current_user.role not in {"MUKHYA_SEVIKA", "ADMIN"} or rec.deleted_at
                or data.get("status") != "ESCALATED" or data.get("kind") != "STOCKOUT"
                or not isinstance(rec_ward, str) or db.get(Ward, rec_ward) is None
                or not isinstance(data.get("month"), str)
                or data.get("report_id") != f"sup_audit_{rec_ward}_{data['month']}"
                or data.get("reported_by") != current_user.user_id
            ):
                rejected_indices.append(index)
                continue
            if existing is not None:
                accepted += 1
                continue
        if rec.table == "visits" and "gps_coaching" in data:
            if data.get("gps_status") != "VERIFIED" or data["gps_coaching"] not in ("FAST_TRAVEL", "REPEATED_FIX"):
                data["gps_coaching"] = None
        child_id = data.get("child_id") or getattr(existing, "child_id", None)
        if rec.table == "children":
            household_id = data.get("household_id") or getattr(existing, "household_id", None)
            household = db.get(Household, household_id) if household_id else None
            ward_id = data.get("ward_id") or getattr(existing, "ward_id", None)
            if (
                household is None or household.deleted_at is not None or household.ward_id != ward_id
                or (existing is not None and (existing.ward_id != ward_id or existing.household_id != household_id))
                or (current_user.role == "AWW" and ward_id != current_user.ward_id)
            ):
                rejected_indices.append(index)
                continue
            for field in ("status", "migrated_on", "migration_reason"):
                data.pop(field, None)
        child = db.get(Child, child_id) if child_id and rec.table != "children" else None
        if current_user.role == Role.AWW.value and any(
            ward_id and ward_id != current_user.ward_id
            for ward_id in (getattr(existing, "ward_id", None), getattr(child, "ward_id", None))
        ):
            rejection_reasons[index] = "WARD_ACCESS"
            rejected_indices.append(index)
            continue
        if child_id and rec.table != "children" and (child is None or child.deleted_at is not None):
            rejection_reasons[index] = "CHILD_UNAVAILABLE"
            rejected_indices.append(index)
            continue
        if existing is not None and getattr(existing, "child_id", child_id) != child_id:
            rejection_reasons[index] = "RECORD_CHANGED"
            rejected_indices.append(index)
            continue
        if is_measurement_change and (
            existing is None
            or (is_correction and (existing.deleted_at is not None or rec.deleted_at is not None or is_deletion))
            or (is_deletion and rec.deleted_at is None)
            or data.get("meas_id") != existing.meas_id or rec.client_uuid != existing.client_uuid
            or child is None or child.status == "MIGRATED_OUT"
        ):
            if existing is not None and data.get("meas_id") == existing.meas_id and child is not None:
                rejected_measurements[existing.meas_id] = existing
            rejection_reasons[index] = "RECORD_MISSING" if existing is None else (
                "CHILD_UNAVAILABLE" if child is None or child.status == "MIGRATED_OUT" else "RECORD_CHANGED"
            )
            rejected_indices.append(index)
            continue
        if (
            rec.table == "supply_reports"
            and rec.version == 1
            and rec.deleted_at is None
            and existing is not None
            and existing.client_uuid == rec.client_uuid
            and existing.deleted_at is None
            and existing.reported_by == current_user.user_id
            and all(getattr(existing, key) == data.get(key) for key in ("ward_id", "month", "kind", "note"))
        ):
            # Earlier clients submitted the report directly before uploading the same outbox entry.
            if existing.report_id != data.get("report_id"):
                existing.updated_at = datetime.now(timezone.utc)
            accepted += 1
            continue
        if (
            rec.table == "actions"
            and data.get("status") == ActionStatus.RE_MEASURED.value
            and (child_id, incoming_ts) in measurement_attempts
        ):
            if existing is not None and existing.client_uuid == rec.client_uuid and rec.deleted_at is None:
                # Republish the server state so it replaces the older client's optimistic copy.
                if existing.version <= rec.version:
                    existing.version = rec.version + 1
                    existing.updated_at = datetime.now(timezone.utc)
                accepted += 1
            else:
                rejected_indices.append(index)
            continue
        done_request = None
        if rec.table == "actions" and rec.deleted_at is None and data.get("status") == ActionStatus.DONE.value:
            try:
                done_request = ActionDoneRequest(
                    override_not_applicable=data.get("override_not_applicable", False),
                    override_reason=data.get("override_reason"),
                    override_note=data.get("override_note"),
                )
            except ValidationError:
                rejected_indices.append(index)
                continue
            if child is None or (existing and existing.status == ActionStatus.RE_MEASURED.value):
                rejected_indices.append(index)
                continue
        if existing is not None:
            existing_ts = _to_utc(existing.updated_at)
            same_write = rec.client_uuid == existing.client_uuid and rec.version == existing.version and incoming_ts == existing_ts
            if is_deletion:
                same_write = same_write and existing.deleted_at is not None and _to_utc(existing.deleted_at) == _to_utc(rec.deleted_at)
            repair_completion = same_write and done_request is not None and existing.resolved_at is None
            if same_write and not repair_completion:
                accepted += 1
                continue
            if rec.table == "measurements" and existing.deleted_at is not None and rec.deleted_at is None:
                rejected_measurements[existing.meas_id] = existing
                rejection_reasons[index] = "RECORD_CHANGED"
                rejected_indices.append(index)
                continue
            if is_measurement_change:
                base_version = data.get("deletion_base_version" if is_deletion else "correction_base_version")
                if existing.deleted_at is not None or type(base_version) is not int or base_version != existing.version or rec.version != base_version + 1:
                    rejected_measurements[existing.meas_id] = existing
                    rejection_reasons[index] = "STALE_VERSION"
                    rejected_indices.append(index)
                    continue
            if rec.table in {"vhsnd_session", "vhsnd_weight_checks"} and (
                rec.client_uuid == existing.client_uuid and rec.version < existing.version
            ):
                accepted += 1  # An older outbox retry is already superseded.
                continue
            # LWW conflict resolution: higher version wins, tie-break on later UTC updated_at
            if not repair_completion and (rec.version < existing.version or (
                rec.version == existing.version and incoming_ts <= existing_ts
            )):
                rejection_reasons[index] = "STALE_VERSION"
                rejected_indices.append(index)
                continue

        if rec.table == "vhsnd_session" and "scale_label" in data:
            label = data["scale_label"]
            if label is not None and (not isinstance(label, str) or not label.strip() or len(label.strip()) > 32):
                rejected_indices.append(index)
                continue
            data["scale_label"] = label.strip() if label is not None else None
            if existing is not None and data["scale_label"] != existing.scale_label:
                if existing.ended_at or db.query(Measurement.meas_id).filter(
                    Measurement.session_id == existing.session_id,
                    Measurement.deleted_at.is_(None),
                ).first():
                    rejected_indices.append(index)
                    continue

        if rec.table == "vhsnd_weight_checks":
            data = _validated_weight_check(db, current_user, rec, existing)
            if data is None:
                rejected_indices.append(index)
                continue

        if rec.table == "measurements" and rec.deleted_at is None:
            if child is None:
                rejected_indices.append(index)
                continue
            if existing is not None:
                if is_correction:
                    editable = ("weight_kg", "len_ht_cm", "muac_cm", "muac_band", "oedema", "entry_method")
                    data = {field: data[field] for field in editable if field in data}
                data = {**{col.name: getattr(existing, col.name) for col in model_cls.__table__.columns}, **data}
            try:
                measurement = MeasurementCreate.model_validate(data)
            except ValidationError:
                if is_correction:
                    rejected_measurements[existing.meas_id] = existing
                rejection_reasons[index] = "INVALID_VALUES"
                rejected_indices.append(index)
                continue
            muac_band = measurement.muac_band.value if (
                measurement.muac_band and is_feature_enabled("muac_band", default=False)
            ) else None
            weight = round(measurement.weight_kg, 1)
            height = round(measurement.len_ht_cm, 1)
            muac = round(measurement.muac_cm, 1) if measurement.muac_cm is not None else None
            if is_correction and measurement.age_days / 30.4375 < 6:
                muac = muac_band = None
            l0 = check_measurement_l0(
                db, child.child_id, current_user.user_id, measurement.age_days,
                weight, height, muac, incoming_ts, muac_band,
                before_reading=existing if is_correction else None,
                measurement_date=measurement.date,
            )
            if l0.has_blocking:
                if is_correction:
                    rejected_measurements[existing.meas_id] = existing
                rejection_reasons[index] = "INVALID_MEASUREMENT"
                rejected_indices.append(index)
                continue
            score = score_measurement_who(
                weight, height, child.sex, measurement.age_days, measurement.meas_type.value,
                muac, measurement.oedema, muac_band,
            )
            data.update(
                **score, ward_id=child.ward_id, weight_kg=weight, len_ht_cm=height,
                muac_cm=muac, muac_band=muac_band, is_scripted=child.is_scripted,
                is_practice=child.is_practice,
            )
            if is_correction:
                data["tier"] = {"SAM": "RED", "MAM": "YELLOW", "NORMAL": "GREEN"}[score["l1_class"]]
                _audit_measurement_correction(
                    db, existing, current_user.user_id, incoming_ts, measurement.entry_method.value,
                    payload.device_id, l0.guardian_warnings + l0.dq_audit_flags,
                )
                corrections[child.child_id] = min(corrections.get(child.child_id, existing.date), existing.date)
                corrected_ids.add(existing.meas_id)
            elif measurement.meas_id not in audited_measurements and db.get(MeasurementAudit, measurement.meas_id) is None:
                db.add(MeasurementAudit(
                    meas_id=measurement.meas_id,
                    entered_by=current_user.user_id,
                    entered_at=incoming_ts,
                    entry_method=measurement.entry_method.value,
                    device_id=payload.device_id,
                    edited_from=measurement.edited_from,
                    guardian_msg="; ".join(l0.guardian_warnings + l0.dq_audit_flags) or None,
                    accepted=True,
                ))
                audited_measurements.add(measurement.meas_id)

        if is_deletion:
            _audit_measurement_correction(
                db, existing, current_user.user_id, incoming_ts, "TYPED", payload.device_id, [], deleted=True,
            )
            corrections[child.child_id] = min(corrections.get(child.child_id, existing.date), existing.date)
            corrected_ids.add(existing.meas_id)
            data = {}  # A deletion preserves the reading and only writes the tombstone.

        if rec.table == "actions":
            for field in ("override_not_applicable", "override_reason", "override_note", "override_by", "override_at", "received_at"):
                data.pop(field, None)
            if done_request is not None:
                if existing:
                    data = {}
                else:
                    data.update(status=ActionStatus.OPEN.value, resolved_at=None)
        if rec.table == "measurements":
            data.pop("received_at", None)
        previous_referral_status = existing.status if rec.table == "referrals" and existing else None
        if rec.table == "referrals" and rec.deleted_at is None:
            next_status = data.get("status", previous_referral_status or ReferralStatus.GENERATED.value)
            criteria = data.get("criteria", getattr(existing, "criteria", None))
            facility_id = data.get("facility_id", getattr(existing, "facility_id", None))
            if not isinstance(criteria, str) or not isinstance(next_status, str) or next_status not in {item.value for item in ReferralStatus} or (
                next_status == ReferralStatus.SENT.value
                and previous_referral_status != next_status
                and data.get("sent_confirmed") is not True
            ) or not referral_status_allowed(
                db, criteria, facility_id, child.ward_id if child else data.get("ward_id"), next_status, previous_referral_status,
            ):
                rejected_indices.append(index)
                continue
        if existing is not None:
            for col in model_cls.__table__.columns:
                if rec.table == "visits" and col.name in {"lat", "lng", "dist_m"}:
                    continue
                if col.name in data and not col.primary_key:
                    setattr(existing, col.name, _parse_payload_value(col.type, data[col.name]))
            row = existing
        else:
            kwargs: dict[str, Any] = {}
            for col in model_cls.__table__.columns:
                if rec.table == "visits" and col.name in {"lat", "lng", "dist_m"}:
                    continue
                if col.name in data:
                    kwargs[col.name] = _parse_payload_value(col.type, data[col.name])
            row = model_cls(**kwargs)
            db.add(row)
        row.client_uuid = rec.client_uuid
        row.version = rec.version
        row.updated_at = incoming_ts
        row.deleted_at = _to_utc(rec.deleted_at) if rec.deleted_at else None
        if done_request is not None:
            completion_time = min(max(incoming_ts, _to_utc(row.created)), datetime.now(timezone.utc))
            mark_action_done(
                db, row, child.ward_id, completion_time, actor_id=current_user.user_id,
                override_reason=done_request.override_reason, override_note=done_request.override_note,
            )
            row.updated_at = incoming_ts
            row.version = rec.version
        if rec.table == "measurements":
            measurement_writes[row.meas_id] = (row, incoming_ts)
            if existing is None and rec.deleted_at is None:
                new_measurement_ids.setdefault(row.child_id, set()).add(row.meas_id)
        accepted += 1
        # Later records in the same batch may update this row or refer to its child.
        db.flush()
        if model_cls in RECEIPT_MODELS and rec.table != "measurements":
            newly_received.append(row)
        if rec.table == "referrals" and rec.deleted_at is None and row.status != previous_referral_status:
            _record_referral_event(db, row, current_user, incoming_ts)

        if child is not None and (rec.deleted_at is None or is_deletion) and rec.table in {
            "measurements", "attendance", "illness", "immunisation", "referrals",
        }:
            record_date = getattr(row, "date", None) or getattr(row, "start", None) or getattr(row, "given", None)
            asof = record_date or incoming_ts.date()
            risk_dates[child.child_id] = max(risk_dates.get(child.child_id, asof), asof)

    # A successful batch makes both the raw writes and their derived results visible.
    for child_id, asof in risk_dates.items():
        if child_id in corrections:
            history_dates = {day for (day,) in db.query(Risk.asof).filter(
                Risk.child_id == child_id, Risk.asof >= corrections[child_id],
            ).all()}
            latest_measurement_date = db.query(Measurement.date).filter(
                Measurement.child_id == child_id, Measurement.deleted_at.is_(None),
            ).order_by(Measurement.date.desc()).first()
            history_dates.update((asof, corrections[child_id]))
            if latest_measurement_date is not None:
                history_dates.add(latest_measurement_date[0])
            current_asof = max(history_dates)
            for day in sorted(history_dates - {current_asof}):
                evaluate_child_risk(db, child_id, day, persist=True, refresh_history_only=True)
                db.flush()
            actual_remeasurements = new_measurement_ids.get(child_id, set()) - corrected_ids
            evaluate_child_risk(
                db, child_id, current_asof, persist=True, remeasurement_ids=actual_remeasurements,
                preserve_followups=not actual_remeasurements,
            )
            db.flush()
            continue
        evaluate_child_risk(
            db, child_id, asof, persist=True, remeasurement_ids=new_measurement_ids.get(child_id, ()),
        )
        db.flush()
    if measurement_writes:
        received_at = datetime.now(timezone.utc)
        for row, client_timestamp in measurement_writes.values():
            row.received_at = received_at
            # Derived changes and the receipt timestamp must preserve the upload's conflict metadata.
            row.updated_at = client_timestamp
            flag_modified(row, "updated_at")
    for row in newly_received:
        row.received_at = datetime.now(timezone.utc)
        flag_modified(row, "updated_at")
    authoritative_readings = [_to_sync_record("measurements", row) for row in rejected_measurements.values()]
    db.commit()
    return SyncPushResponse(
        accepted=accepted,
        conflicts=[payload.records[index].client_uuid for index in rejected_indices],
        rejected_indices=rejected_indices,
        rejection_reasons=rejection_reasons,
        rejected_measurements=authoritative_readings,
        server_ts=datetime.now(timezone.utc),
    )


def _audit_measurement_correction(db, reading, actor_id, timestamp, entry_method, device_id, warnings, *, deleted=False):
    audit = db.get(MeasurementAudit, reading.meas_id)
    if audit is None:
        audit = MeasurementAudit(
            meas_id=reading.meas_id, entered_by=actor_id, entered_at=timestamp,
            entry_method=entry_method, device_id=device_id, accepted=True,
        )
        db.add(audit)
    try:
        history = json.loads(audit.edited_from or "{}")
    except (ValueError, TypeError):
        history = {}
    if not isinstance(history, dict) or not isinstance(history.get("corrections"), list):
        history = {"previous_audit": audit.edited_from, "corrections": []}
    history["corrections"].append({
        "operation": "DELETE" if deleted else "EDIT",
        "version": reading.version, "corrected_by": actor_id, "corrected_at": timestamp.isoformat(),
        "entry_method": entry_method, "previous_reading": {
            field: getattr(reading, field) for field in ("weight_kg", "len_ht_cm", "muac_cm", "muac_band", "oedema")
        },
    })
    audit.edited_from = json.dumps(history, ensure_ascii=False)
    if not deleted:
        audit.guardian_msg = "; ".join(warnings) or None
        audit.accepted = True


def _validated_weight_check(
    db: Session, user: User, rec: SyncRecord, existing: Optional[VhsndWeightCheck],
) -> Optional[dict[str, Any]]:
    if user.role != Role.AWW.value or rec.deleted_at or (existing and existing.client_uuid != rec.client_uuid):
        return None
    try:
        check = VhsndWeightCheckWrite.model_validate(rec.payload)
    except ValidationError:
        return None
    session = db.get(VhsndSession, check.session_id)
    if (
        not session or session.deleted_at or session.mode != "LIVE" or not session.scale_label
        or session.ward_id != user.ward_id or (existing and existing.session_id != check.session_id)
    ):
        return None
    originals = db.query(Measurement).filter(
        Measurement.session_id == session.session_id,
        Measurement.ward_id == session.ward_id,
        Measurement.deleted_at.is_(None),
        Measurement.is_practice.is_(False),
    ).all()
    by_id = {row.meas_id: row for row in originals}
    if check.eligible_count > len({row.child_id for row in originals}):
        return None
    if any(
        sample.meas_id not in by_id or sample.original_kg != by_id[sample.meas_id].weight_kg
        for sample in check.samples
    ) or len({by_id[sample.meas_id].child_id for sample in check.samples}) != len(check.samples):
        return None
    data = check.model_dump()
    for sample in data["samples"]:
        sample["child_id"] = by_id[sample["meas_id"]].child_id
    complete = check.samples[0].repeat_kg is not None
    if existing:
        if existing.completed_by or not complete:
            return None
        if any(data[key] != getattr(existing, key) for key in ("eligible_count", "shifted_count", "direction")):
            return None
        original_fields = ("meas_id", "expected_kg", "original_kg")
        if len(existing.samples) != len(data["samples"]) or any(
            any(old[key] != new[key] for key in original_fields)
            for old, new in zip(existing.samples, data["samples"])
        ):
            return None
    return {
        **data, "ward_id": session.ward_id, "completed_by": user.user_id if complete else None,
        "received_at": datetime.now(timezone.utc),
    }


@api_router.get("/sync/pull", response_model=SyncPullResponse, tags=["sync"])
def sync_pull(
    since: Optional[datetime] = Query(default=None),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> SyncPullResponse:
    records: list[SyncRecord] = []
    since_utc = _to_utc(since) if since else None
    server_ts = _sync_pull_watermark(db)
    check_session_ids: list[str] = []
    for table_name, (model_cls, _) in _SYNC_MODEL_MAP.items():
        if table_name == "vhsnd_session":
            continue

        if table_name in ("household_location_updates", "thr_callbacks") and current_user.role == Role.AWW.value:
            continue
        q = _scoped_sync_query(db, model_cls, current_user)
        if since_utc is not None:
            change_time = (
                model_cls.received_at if model_cls in {Measurement, VhsndWeightCheck, FollowupEvent}
                else model_cls.updated_at
            )
            if model_cls in (RECEIPT_MODELS | {Action}) and model_cls is not Measurement:
                q = q.filter((model_cls.received_at > since_utc) | (model_cls.updated_at > since_utc))
            else:
                q = q.filter(change_time > since_utc)
        rows = q.all()
        if model_cls is VhsndWeightCheck:
            check_session_ids.extend(row.session_id for row in rows)
        records.extend(_to_sync_record(table_name, row) for row in rows)

    sessions = _scoped_sync_query(db, VhsndSession, current_user)
    if since_utc is not None:
        sessions = sessions.filter(
            (VhsndSession.updated_at > since_utc) | VhsndSession.session_id.in_(check_session_ids)
        )
    records.extend(_to_sync_record("vhsnd_session", row) for row in sessions.all())

    rations = _scoped_sync_query(db, Thr, current_user).join(Child, Child.child_id == Thr.child_id).filter(
        Thr.pickup_recorded_at.is_not(None), Child.deleted_at.is_(None),
    )
    if current_user.role == Role.AWW.value:
        rations = rations.filter(Child.ward_id == current_user.ward_id)
    if since_utc is not None:
        rations = rations.filter(Thr.pickup_recorded_at > since_utc)
    ration_updates = [ThrRead.model_validate(row) for row in rations.all()]
    if current_user.role == Role.AWW.value:
        db.query(User).filter(
            User.user_id == current_user.user_id,
            (User.last_sync_at.is_(None)) | (User.last_sync_at < server_ts),
        ).update({User.last_sync_at: server_ts}, synchronize_session=False)
        db.commit()
    return SyncPullResponse(
        since=since,
        records=records,
        ration_updates=ration_updates,
        server_ts=server_ts,
    )


def _sync_pull_watermark(db: Session) -> datetime:
    # Wait for measurement writers already holding a write lock before advancing the cursor.
    # Subsequent uploads stamp their rows after their first flush, so they cannot fall behind it.
    dialect = db.get_bind().dialect.name
    if dialect == "postgresql":
        db.execute(text("LOCK TABLE measurements IN SHARE MODE"))
    elif dialect == "sqlite":
        db.execute(text("UPDATE measurements SET received_at = received_at WHERE 0"))
    server_ts = datetime.now(timezone.utc)
    db.commit()
    return server_ts


def _scoped_sync_query(db, model_cls, current_user):
    q = db.query(model_cls)
    if current_user.role == "AWW":
        if model_cls is Action:
            ward = enforce_ward_scope(current_user, None)
            q = q.join(Child, Child.child_id == Action.child_id).filter(Child.ward_id == ward)
        elif hasattr(model_cls, "ward_id"):
            q = q.filter(model_cls.ward_id == current_user.ward_id)
    return q


def _to_sync_record(table_name, row):
    payload = {}
    for col in row.__table__.columns:
        if col.name in {"client_uuid", "updated_at", "version", "deleted_at", "received_at"}:
            continue
        if table_name == "visits" and col.name in {"lat", "lng", "dist_m"}:
            continue
        val = getattr(row, col.name)
        payload[col.name] = val.isoformat() if isinstance(val, (date, datetime)) else val
    return SyncRecord(
        table=table_name, client_uuid=row.client_uuid, updated_at=_to_utc(row.updated_at),
        version=row.version, deleted_at=_to_utc(row.deleted_at) if row.deleted_at else None,
        payload=payload,
    )


def _followup_ward(user: User) -> str:
    if user.role != Role.AWW.value or not user.ward_id:
        raise HTTPException(status_code=403, detail="Follow-up Agent requires an Anganwadi worker")
    return user.ward_id


@api_router.get("/followups", tags=["followups"])
def list_followups(
    asof: date = Query(...), current_user: User = Depends(get_current_user), db: Session = Depends(get_db),
):
    return {"cases": review_cases(db, _followup_ward(current_user), asof)}


@api_router.get("/followups/plan", tags=["followups"])
def get_followup_plan(
    case_id: str = Query(..., max_length=80),
    fingerprint: str = Query(..., pattern=r"^[a-f0-9]{64}$"),
    asof: date = Query(...),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    case = next(iter(review_cases(db, _followup_ward(current_user), asof, case_id)), None)
    if not case:
        raise HTTPException(status_code=404, detail="Follow-up not found")
    if case["fingerprint"] != fingerprint or case["status"] != "REVIEW":
        raise HTTPException(status_code=409, detail="Follow-up changed. Review the latest evidence.")
    return {"fingerprint": fingerprint, **plan_case(case)}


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


@api_router.post("/children/onboard", status_code=201, tags=["children"])
def register_child(payload: OnboardingInput, current_user: User = Depends(get_current_user),
                   db: Session = Depends(get_db)):
    result = onboard_child(db, current_user, payload, datetime.now(timezone.utc))
    db.commit()
    return result


@api_router.patch("/households/{household_id}/location", tags=["households"])
def change_household_location(household_id: str, payload: LocationInput,
                              current_user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    household, audit = update_location(db, current_user, household_id, payload)
    result = {"household": model_row(household), "audit": model_row(audit)}
    db.commit()
    return result


@api_router.patch("/children/{child_id}/status", tags=["children"])
def change_child_status(child_id: str, payload: MigrationInput, current_user: User = Depends(get_current_user),
                        db: Session = Depends(get_db)):
    child = mark_migrated(db, current_user, child_id, payload)
    result = {**model_row(child), "enrollment_status": child.status}
    db.commit()
    return result


@api_router.get("/supervisor/household-location-audit", tags=["supervisor"])
def household_location_audit(ward_id: Optional[str] = None, current_user: User = Depends(get_current_user),
                             db: Session = Depends(get_db)):
    _require_supervisor(current_user)
    events = db.query(HouseholdLocationUpdate)
    visits = db.query(Visit).filter(
        Visit.deleted_at.is_(None), (Visit.gps_status == "OUT_OF_RANGE") | (Visit.dist_bucket == ">450m"),
    )
    if ward_id:
        events = events.filter(HouseholdLocationUpdate.ward_id == ward_id)
        visits = visits.filter(Visit.ward_id == ward_id)
    return {
        "location_updates": [model_row(row) for row in events.order_by(HouseholdLocationUpdate.received_at.desc()).limit(30)],
        "out_of_range_visits": [
            {key: value for key, value in model_row(row).items() if key not in {"lat", "lng", "dist_m"}}
            for row in visits.order_by(Visit.updated_at.desc()).limit(30)
        ],
    }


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
    household = scoped_row(db, Household, payload.household_id, current_user)
    if household.ward_id != payload.ward_id:
        raise HTTPException(422, "Household belongs to another ward")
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
    muac_band = (
        payload.muac_band.value
        if (is_feature_enabled("muac_band", default=False) and payload.muac_band is not None)
        else None
    )

    l0 = check_measurement_l0(
        db=db,
        child_id=payload.child_id,
        entered_by=current_user.user_id,
        age_days=payload.age_days,
        weight_kg=wt,
        len_ht_cm=ht,
        muac_cm=muac,
        now_utc=now_utc,
        muac_band=muac_band,
        measurement_date=payload.date,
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
        muac_band=muac_band,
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
        muac_band=muac_band,
        oedema=payload.oedema,
        z_wfh=scored["z_wfh"],
        z_wfa=scored["z_wfa"],
        z_hfa=scored["z_hfa"],
        z_muac=scored["z_muac"],
        l1_class=scored["l1_class"],
        is_scripted=child.is_scripted,
        is_practice=child.is_practice,
        session_id=payload.session_id,
        entry_mode=payload.entry_mode,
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
    evaluate_child_risk(db, child.child_id, payload.date, persist=True, remeasurement_ids=(meas.meas_id,))
    meas.received_at = datetime.now(timezone.utc)
    db.commit()
    db.refresh(meas)

    out = MeasurementRead.model_validate(meas)
    out.dq_flags = l0.flags
    out.guardian_warnings = l0.guardian_warnings
    out.data_quality_warnings = [DataIntegrityWarning.model_validate(item) for item in l0.data_quality_warnings]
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
    age_m = max(0.0, (payload.asof - child.dob).days / 30.4375)
    age_band = "0_6M" if age_m < 6 else ("6_24M" if age_m < 24 else ("24_36M" if age_m < 36 else "36_72M"))
    trig = risk_obj.l2_flags[0] if risk_obj.l2_flags else risk_obj.l1_class
    citations = [
        GuidelineSnippetRead.model_validate(c)
        for c in retrieve_guidelines(age_band=age_band, trigger=trig, top_k=2)
    ]
    return RiskEvaluateResponse(
        risk=RiskRead.model_validate(risk_obj),
        reasons=[RiskReasonRead.model_validate(r) for r in reason_objs],
        citations=citations,
    )


@api_router.get(
    "/rag/guidelines",
    response_model=list[GuidelineSnippetRead],
    tags=["rag"],
)
def get_rag_guidelines(
    age_band: Optional[str] = Query(default=None),
    trigger: Optional[str] = Query(default=None),
    q: Optional[str] = Query(default=None),
    top_k: int = Query(default=3, ge=1, le=10),
    current_user: User = Depends(get_current_user),
) -> list[GuidelineSnippetRead]:
    return [
        GuidelineSnippetRead.model_validate(c)
        for c in retrieve_guidelines(age_band=age_band, trigger=trigger, query=q, top_k=top_k)
    ]


@api_router.get(
    "/rag/action/{action_code}",
    response_model=GroundedActionAdviceRead,
    tags=["rag"],
)
def get_rag_action_advice(
    action_code: str,
    age_band: Optional[str] = Query(default=None),
    trigger: Optional[str] = Query(default=None),
    current_user: User = Depends(get_current_user),
) -> GroundedActionAdviceRead:
    data = get_grounded_action_advice(action_code=action_code, age_band=age_band, trigger=trigger)
    return GroundedActionAdviceRead.model_validate(data)


@api_router.get("/qa/poochhiye/health", response_model=PoochhiyeHealthResponse, tags=["poochhiye"])
def get_poochhiye_health(request: Request, response: Response, db: Session = Depends(get_db)) -> PoochhiyeHealthResponse:
    from app.services.llm_gateway import get_gateway_status

    chunks = guideline_kb_chunk_count()
    db_ok, ward_tables_ok = ward_database_health(db)
    response.headers["Cache-Control"] = "no-store"
    return PoochhiyeHealthResponse(
        kb_loaded=bool(chunks), kb_chunk_count=chunks, db_ok=db_ok, ward_tables_ok=ward_tables_ok,
        llm_configured=any(provider["configured"] for provider in get_gateway_status()["providers"]),
        version=request.app.version,
    )


@api_router.post(
    "/qa/poochhiye",
    response_model=PoochhiyeQaResponse,
    tags=["rag", "poochhiye"],
)
def post_poochhiye_qa(
    payload: PoochhiyeQaRequest,
    response: Response,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> PoochhiyeQaResponse:
    if not is_feature_enabled("poochhiye", default=True):
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail={"code": "feature_disabled", "feature": "poochhiye"},
        )
    if current_user.role not in {Role.AWW.value, Role.MUKHYA_SEVIKA.value, Role.ADMIN.value}:
        raise HTTPException(status_code=403, detail="Poochhiye requires worker or supervisor access")
    response.headers["Cache-Control"] = "no-store"
    q = (payload.question or payload.question_hi or "").strip()
    if current_user.role == Role.AWW.value and not current_user.ward_id and payload.ward_id is None:
        # An unassigned worker can read the guidebook without opening sector data.
        return PoochhiyeQaResponse(**answer_poochhiye(q, age_band=payload.age_band, asof=payload.asof))
    ward_id = enforce_ward_scope(current_user, payload.ward_id)
    return PoochhiyeQaResponse(**answer_poochhiye(
        q, age_band=payload.age_band, db=db, ward_id=ward_id, asof=payload.asof,
        child_id=payload.child_id,
    ))


@api_router.get("/actions", response_model=list[ActionRead], tags=["actions"])
def list_actions(
    ward_id: Optional[str] = Query(default=None),
    asof: Optional[date] = Query(default=None),
    status_filter: Optional[ActionStatus] = Query(default=None, alias="status"),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[ActionRead]:
    scoped_ward = enforce_ward_scope(current_user, ward_id)
    if escalate_overdue_red_actions(db, asof=asof, ward_id=scoped_ward):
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
    action = db.get(Action, action_id, with_for_update=True)
    if action is None or action.deleted_at is not None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Action not found")

    child = db.get(Child, action.child_id)
    if child is None or child.deleted_at is not None:
        raise HTTPException(status_code=404, detail="Child not found")
    enforce_ward_scope(current_user, child.ward_id)

    completion = payload or ActionDoneRequest()
    mark_action_done(
        db, action, ward_id=child.ward_id, actor_id=current_user.user_id,
        override_reason=completion.override_reason, override_note=completion.override_note,
    )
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
    ward_id: Optional[str] = Query(default=None),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[ActionRead]:
    scoped_ward = enforce_ward_scope(current_user, ward_id)
    escalated = escalate_overdue_red_actions(db, asof=asof, ward_id=scoped_ward)
    if escalated:
        db.commit()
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


def _record_referral_event(db: Session, referral: Referral, actor: User, ts: datetime) -> None:
    db.add(ReferralEvent(
        event_id=f"rev_{uuid.uuid4().hex[:10]}",
        ref_id=referral.ref_id,
        ts=ts,
        status=referral.status,
        actor=actor.user_id,
    ))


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
    if not referral_status_allowed(db, payload.criteria, payload.facility_id, child.ward_id, payload.status.value):
        raise HTTPException(status_code=422, detail="Referral destination or status does not fit this referral")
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
    _record_referral_event(db, ref, current_user, now_utc)
    evaluate_child_risk(db, child.child_id, now_utc.date(), persist=True)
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

    if not referral_status_allowed(db, ref.criteria, ref.facility_id, ref.ward_id, payload.status.value, ref.status):
        raise HTTPException(status_code=422, detail="Status does not fit this referral")
    now_utc = datetime.now(timezone.utc)
    ref.status = payload.status.value
    if payload.admitted_on is not None:
        ref.admitted_on = payload.admitted_on
    elif payload.status == ReferralStatus.ADMITTED and ref.admitted_on is None:
        ref.admitted_on = now_utc.date()

    if payload.discharged_on is not None:
        ref.discharged_on = payload.discharged_on
    elif payload.status in (ReferralStatus.DISCHARGED, ReferralStatus.COMPLETED) and ref.discharged_on is None:
        ref.discharged_on = now_utc.date()

    ref.version += 1
    ref.updated_at = now_utc
    _record_referral_event(db, ref, current_user, now_utc)
    db.flush()
    evaluate_child_risk(db, ref.child_id, now_utc.date(), persist=True)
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
    context = REFERRAL_CONTEXTS.get(ref.criteria, {})
    nrc = facility.type == "NRC" if facility else context.get("type", "NRC") == "NRC"
    fallback_facility = "जिला पोषण पुनर्वास केंद्र (NRC)" if nrc else "ANM / PHC"
    fac_name = html.escape((facility.name_hi or facility.name) if facility else fallback_facility)
    title = html.escape(context.get("title_hi") or (
        "पोषण पुनर्वास केंद्र (NRC) रेफरल पर्ची" if nrc else "स्वास्थ्य रेफरल पर्ची"
    ))
    reason = html.escape(context.get("reason_hi") or ref.criteria)
    guidance = html.escape(context.get("step_hi") or (
        "NRC में आकलन की व्यवस्था के लिए स्वास्थ्य टीम से संपर्क करें।" if nrc
        else "स्वास्थ्य केंद्र से समीक्षा की व्यवस्था करें।"
    ))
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
        "COMPLETED": "समीक्षा पूरी",
    }
    status_hi = status_hi_map.get(ref.status, ref.status)

    page = f"""<!doctype html>
<html lang="hi">
<head>
  <meta charset="utf-8" />
  <title>{title} — {child_name}</title>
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
    <h1>नन्हा कदम — {title}</h1>
    <div class="meta">रेफरल आईडी: {html.escape(ref.ref_id)} · दिनांक: {ref.created.date().isoformat()} · स्थिति: <span class="badge">{status_hi}</span></div>
    <div class="row"><strong>बच्चे का नाम:</strong> {child_name} ({sex_hi}, {age_m} माह)</div>
    <div class="row"><strong>वार्ड:</strong> {html.escape(ref.ward_id or "-")}</div>
    <div class="row"><strong>रेफरल केंद्र:</strong> {fac_name}</div>
    <div class="row"><strong>माप विवरण:</strong> {html.escape(meas_line)}</div>
    <div class="row"><strong>रेफरल कारण:</strong> {reason}</div>
    <div class="row" style="margin-top:16px; font-size:14px; color:#374151;">
      {guidance}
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
            ACTIVE_CHILD,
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


def _require_supervisor(current_user: User) -> None:
    if current_user.role == "AWW":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Supervisor endpoint requires MUKHYA_SEVIKA or ADMIN role",
        )


@api_router.get("/queue", response_model=WardQueueResponse, tags=["queue"])
def get_my_queue(ward_id: Optional[str] = None, asof: Optional[date] = None,
                 current_user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    scoped_ward = enforce_ward_scope(current_user, ward_id)
    if scoped_ward is None:
        raise HTTPException(422, "Select a ward")
    return get_ward_queue(scoped_ward, asof, current_user, db)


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
    _require_supervisor(current_user)
    q = db.query(WardMetricsWeekly)
    if week:
        q = q.filter(WardMetricsWeekly.week == week)
    rows = q.order_by(WardMetricsWeekly.ward_id.asc()).all()
    return [WardMetricsWeeklyRead.model_validate(r) for r in rows]


@api_router.get(
    "/supervisor/summary",
    response_model=SupervisorSummaryResponse,
    tags=["supervisor"],
)
def get_supervisor_summary(
    ward_id: Optional[str] = Query(default=None),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> SupervisorSummaryResponse:
    _require_supervisor(current_user)

    child_q = db.query(Child).filter(
        Child.deleted_at.is_(None),
        Child.is_practice.is_(False),
        ACTIVE_CHILD,
    )
    if ward_id:
        child_q = child_q.filter(Child.ward_id == ward_id)
    children = child_q.all()
    cids = [c.child_id for c in children]

    tier_counts = TierCounts()
    if cids:
        risk_rows = (
            db.query(Risk)
            .filter(Risk.child_id.in_(cids))
            .order_by(Risk.asof.desc())
            .all()
        )
        latest_risk: dict[str, Risk] = {}
        for r in risk_rows:
            if r.child_id not in latest_risk:
                latest_risk[r.child_id] = r
        for cid in cids:
            r_obj = latest_risk.get(cid)
            if r_obj is None:
                tier_counts.UNSCORED += 1
            elif r_obj.tier == "GREEN":
                tier_counts.GREEN += 1
            elif r_obj.tier == "YELLOW":
                tier_counts.YELLOW += 1
            elif r_obj.tier == "RED":
                tier_counts.RED += 1
            else:
                tier_counts.UNSCORED += 1

    esc_q = (
        db.query(Action)
        .join(Child, Action.child_id == Child.child_id)
        .filter(
            Action.deleted_at.is_(None),
            Action.status == ActionStatus.ESCALATED.value,
        )
    )
    if ward_id:
        esc_q = esc_q.filter(Child.ward_id == ward_id)
    escalated_actions = esc_q.count()

    ref_q = db.query(Referral).filter(
        Referral.deleted_at.is_(None),
        Referral.status.in_([ReferralStatus.GENERATED.value, ReferralStatus.SENT.value]),
        Referral.facility_id.is_(None) | Referral.facility_id.in_(
            db.query(Facility.facility_id).filter(Facility.type == "NRC")
        ),
    )
    if ward_id:
        ref_q = ref_q.filter(Referral.ward_id == ward_id)
    unconfirmed_refs = ref_q.order_by(Referral.created.desc()).all()
    unconfirmed_count = len(unconfirmed_refs)

    return SupervisorSummaryResponse(
        total_children=len(children),
        tier_counts=tier_counts,
        escalated_actions=escalated_actions,
        unconfirmed_nrc_count=unconfirmed_count,
        has_unconfirmed_nrc_banner=unconfirmed_count > 0,
        banner_msg_hi=(
            f"{unconfirmed_count} गंभीर कुपोषित बच्चों का NRC में भर्ती सत्यापन शेष है।"
            if unconfirmed_count > 0
            else None
        ),
        unconfirmed_nrc_referrals=[ReferralRead.model_validate(r) for r in unconfirmed_refs],
    )


@api_router.get("/supervisor/ward-audit", tags=["supervisor"])
def get_supervisor_ward_audit(
    asof: Optional[date] = Query(default=None),
    ward_id: Optional[str] = Query(default=None),
    age_group: str = Query(default="ALL", pattern="^(ALL|HOME|CENTRE)$"),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    _require_supervisor(current_user)
    return build_ward_audit(db, asof or datetime.now(AUDIT_IST).date(), ward_id, age_group)


@api_router.get(
    "/supervisor/dq",
    response_model=SupervisorDqResponse,
    tags=["supervisor"],
)
def get_supervisor_dq(
    ward_id: Optional[str] = Query(default=None),
    asof: Optional[date] = Query(default=None),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> SupervisorDqResponse:
    require_feature("dq_audit")
    _require_supervisor(current_user)

    if run_dq_detectors(db, ward_id=ward_id):
        db.commit()

    live_session_ids = {
        s.session_id
        for s in db.query(VhsndSession)
        .filter(VhsndSession.mode == "LIVE", VhsndSession.deleted_at.is_(None))
        .all()
    }

    # 1. Same-minute bulk entries from MeasurementAudit (excluding LIVE VHSND sessions)
    audit_q = (
        db.query(MeasurementAudit, Measurement)
        .join(Measurement, MeasurementAudit.meas_id == Measurement.meas_id)
        .filter(Measurement.deleted_at.is_(None))
    )
    if ward_id:
        audit_q = audit_q.filter(Measurement.ward_id == ward_id)
    audit_rows = audit_q.order_by(MeasurementAudit.entered_at.asc()).all()

    minute_buckets: dict[tuple[str, datetime], list[tuple[str, Optional[str]]]] = {}
    weights_by_worker: dict[str, list[tuple[Optional[str], float]]] = {}
    for audit, meas in audit_rows:
        weights_by_worker.setdefault(audit.entered_by, []).append((meas.ward_id, float(meas.weight_kg)))
        if is_live_vhsnd_measurement(meas, live_session_ids):
            continue
        ts_utc = _to_utc(audit.entered_at)
        minute_key = ts_utc.replace(second=0, microsecond=0)
        minute_buckets.setdefault((audit.entered_by, minute_key), []).append((audit.meas_id, meas.ward_id))

    same_minute_bulk: list[SameMinuteBulkItem] = []
    for (uid, minute_dt), items in sorted(minute_buckets.items(), key=lambda kv: kv[0][1], reverse=True):
        if len(items) >= 3:
            same_minute_bulk.append(
                SameMinuteBulkItem(
                    user_id=uid,
                    ward_id=items[0][1],
                    minute_utc=minute_dt,
                    count=len(items),
                    meas_ids=[it[0] for it in items],
                )
            )

    # 2. Shrinking heights across child measurement trajectories
    meas_q = db.query(Measurement).filter(Measurement.deleted_at.is_(None))
    if ward_id:
        meas_q = meas_q.filter(Measurement.ward_id == ward_id)
    all_meas = meas_q.order_by(
        Measurement.child_id.asc(),
        Measurement.date.asc(),
        Measurement.measured_at.asc(),
    ).all()

    shrinking_heights: list[ShrinkingHeightItem] = []
    prev_by_child: dict[str, Measurement] = {}
    for m in all_meas:
        prev = prev_by_child.get(m.child_id)
        if prev is not None and float(m.len_ht_cm) < float(prev.len_ht_cm) - 0.5:
            shrinking_heights.append(
                ShrinkingHeightItem(
                    child_id=m.child_id,
                    ward_id=m.ward_id,
                    prev_meas_id=prev.meas_id,
                    curr_meas_id=m.meas_id,
                    prev_cm=round(float(prev.len_ht_cm), 1),
                    curr_cm=round(float(m.len_ht_cm), 1),
                    delta_cm=round(float(m.len_ht_cm) - float(prev.len_ht_cm), 1),
                    date=m.date,
                )
            )
        prev_by_child[m.child_id] = m

    # 3. Terminal-digit heaping (weights ending in .0 or .5 > 80% with >= 5 entries)
    terminal_digit_heaping: list[TerminalDigitHeapingItem] = []
    for uid, wt_items in sorted(weights_by_worker.items()):
        if len(wt_items) < 5:
            continue
        heaped = sum(1 for _, w in wt_items if round((round(w, 1) * 10) % 5) == 0)
        rate = round(heaped / len(wt_items), 4)
        terminal_digit_heaping.append(
            TerminalDigitHeapingItem(
                user_id=uid,
                ward_id=wt_items[0][0],
                total_measurements=len(wt_items),
                heaped_count=heaped,
                heaping_rate=rate,
                flagged=rate > 0.8,
            )
        )

    ev_q = db.query(DqEvent)
    if ward_id:
        ev_q = ev_q.filter(DqEvent.ward_id == ward_id)
    dq_events = ev_q.all()
    events_by_type: dict[str, int] = {}
    unresolved_cnt = 0
    resolved_cnt = 0
    for ev in dq_events:
        events_by_type[ev.type] = events_by_type.get(ev.type, 0) + 1
        if ev.resolved:
            resolved_cnt += 1
        else:
            unresolved_cnt += 1

    return SupervisorDqResponse(
        same_minute_bulk=same_minute_bulk,
        shrinking_heights=shrinking_heights,
        terminal_digit_heaping=terminal_digit_heaping,
        total_same_minute_batches=len(same_minute_bulk),
        total_shrinking_heights=len(shrinking_heights),
        total_heaping_flagged=sum(1 for t in terminal_digit_heaping if t.flagged),
        unresolved_events_count=unresolved_cnt,
        resolved_events_count=resolved_cnt,
        events_by_type=events_by_type,
        integrity_review=ward_integrity_review(db, ward_id, asof or india_timestamp(datetime.now(timezone.utc)).date())
        if ward_id and db.get(Ward, ward_id) is not None else None,
    )


@api_router.get(
    "/supervisor/wards/{ward_id}/spot-checks",
    response_model=WardIntegrityReview,
    tags=["supervisor"],
)
def get_ward_spot_checks(
    ward_id: str,
    asof: Optional[date] = Query(default=None),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict:
    require_feature("dq_audit")
    _require_supervisor(current_user)
    if db.get(Ward, ward_id) is None:
        raise HTTPException(status_code=404, detail="Ward not found")
    return ward_integrity_review(db, ward_id, asof or india_timestamp(datetime.now(timezone.utc)).date())


@api_router.get(
    "/supervisor/dq/events",
    response_model=list[DqEventRead],
    tags=["supervisor"],
)
def list_supervisor_dq_events(
    ward_id: Optional[str] = Query(default=None),
    event_type: Optional[DqEventType] = Query(default=None, alias="type"),
    resolved: Optional[bool] = Query(default=None),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[DqEventRead]:
    require_feature("dq_audit")
    _require_supervisor(current_user)
    if run_dq_detectors(db, ward_id=ward_id):
        db.commit()

    q = db.query(DqEvent)
    if ward_id:
        q = q.filter(DqEvent.ward_id == ward_id)
    if event_type is not None:
        q = q.filter(DqEvent.type == event_type.value)
    if resolved is not None:
        q = q.filter(DqEvent.resolved.is_(resolved))
    rows = q.order_by(DqEvent.detected_at.desc()).all()
    return [
        DqEventRead(
            dq_id=r.dq_id,
            ward_id=r.ward_id,
            user_id=r.user_id,
            meas_id=r.meas_id,
            type=r.type,
            severity=r.severity,
            source=r.source,
            detected_at=r.detected_at,
            resolved=r.resolved,
            resolution=r.resolution,
        )
        for r in rows
    ]


@api_router.post(
    "/supervisor/dq/{dq_id}/resolve",
    response_model=DqEventRead,
    tags=["supervisor"],
)
def resolve_supervisor_dq_event(
    dq_id: str,
    payload: DqResolveRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> DqEventRead:
    require_feature("dq_audit")
    _require_supervisor(current_user)
    ev = db.get(DqEvent, dq_id)
    if ev is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="DQ event not found")

    ev.resolved = True
    ev.resolution = f"{payload.status}: {payload.note}" if payload.note else payload.status
    db.commit()
    db.refresh(ev)
    return DqEventRead(
        dq_id=ev.dq_id,
        ward_id=ev.ward_id,
        user_id=ev.user_id,
        meas_id=ev.meas_id,
        type=ev.type,
        severity=ev.severity,
        source=ev.source,
        detected_at=ev.detected_at,
        resolved=ev.resolved,
        resolution=ev.resolution,
    )


@api_router.get(
    "/supervisor/thr",
    response_model=SupervisorThrResponse,
    tags=["supervisor"],
)
def get_supervisor_thr(
    period: Optional[str] = Query(default=None),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> SupervisorThrResponse:
    require_feature("thr_view")
    _require_supervisor(current_user)
    causes = compute_thr_causes(db, period=period)
    return SupervisorThrResponse(
        period=causes.period,
        total_entitled=causes.total_entitled,
        total_collected=causes.total_collected,
        total_stockout=causes.total_stockout,
        total_family_absent=causes.total_family_absent,
        total_migrated=causes.total_migrated,
        total_other_missed=causes.total_other_missed,
        bottleneck_wards=causes.bottleneck_wards,
        wards=causes.wards,
    )


@api_router.get(
    "/supervisor/thr/causes",
    response_model=SupervisorThrCausesResponse,
    tags=["supervisor"],
)
def get_supervisor_thr_causes(
    period: Optional[str] = Query(default=None),
    ward_id: Optional[str] = Query(default=None),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> SupervisorThrCausesResponse:
    require_feature("thr_view")
    _require_supervisor(current_user)
    return compute_thr_causes(db, period=period, ward_id=ward_id)


@api_router.post(
    "/supply/report",
    response_model=SupplyReportRead,
    status_code=status.HTTP_201_CREATED,
    tags=["thr"],
)
def create_supply_report(
    payload: SupplyReportCreate,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> SupplyReportRead:
    require_feature("thr_view")
    scoped_ward = enforce_ward_scope(current_user, payload.ward_id) or payload.ward_id or current_user.ward_id
    if not scoped_ward:
        raise HTTPException(status_code=422, detail="ward_id is required")

    if payload.client_uuid:
        existing = db.query(SupplyReport).filter(SupplyReport.client_uuid == payload.client_uuid).first()
        if existing is not None:
            return SupplyReportRead.model_validate(existing)

    now_utc = datetime.now(timezone.utc)
    month_str = payload.month or f"{now_utc.year:04d}-{now_utc.month:02d}"
    rep = SupplyReport(
        report_id=f"sup_{uuid.uuid4().hex[:10]}",
        ward_id=scoped_ward,
        month=month_str,
        kind=payload.kind.value,
        note=payload.note,
        reported_by=current_user.user_id,
        reported_at=now_utc,
        status="OPEN",
        client_uuid=payload.client_uuid or str(uuid.uuid4()),
        updated_at=now_utc,
        version=1,
    )
    db.add(rep)
    db.commit()
    db.refresh(rep)
    return SupplyReportRead.model_validate(rep)


@api_router.get(
    "/readiness/me",
    response_model=WorkerReadinessMeResponse,
    tags=["readiness"],
)
def get_my_readiness(
    asof: Optional[date] = Query(default=None),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> WorkerReadinessMeResponse:
    require_feature("readiness")
    status_val, suggestions, _, _, recommended = evaluate_and_persist_readiness(db, current_user, asof=asof)
    db.commit()
    return WorkerReadinessMeResponse(
        user_id=current_user.user_id,
        ward_id=current_user.ward_id,
        readiness_status=status_val,
        encouragement_hi=ENCOURAGEMENT_HI.get(status_val, "आप तैयार हैं ✓"),
        encouragement_en=ENCOURAGEMENT_EN.get(status_val, "You are field ready ✓"),
        recommended_cases=recommended,
        abhyas_completed=bool(current_user.abhyas_completed),
        coaching_suggestions=suggestions,
    )


@api_router.get(
    "/supervisor/readiness",
    response_model=SupervisorReadinessResponse,
    tags=["supervisor"],
)
def get_supervisor_readiness(
    asof: Optional[date] = Query(default=None),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> SupervisorReadinessResponse:
    require_feature("readiness")
    _require_supervisor(current_user)

    awws = (
        db.query(User)
        .filter(User.role == Role.AWW.value)
        .order_by(User.ward_id.asc(), User.user_id.asc())
        .all()
    )
    tp_rows = (
        db.query(TrainingProgress)
        .order_by(TrainingProgress.user_id.asc(), TrainingProgress.module.asc(), TrainingProgress.attempt.asc())
        .all()
    )
    tp_by_user: dict[str, list[TrainingProgress]] = {}
    for tp in tp_rows:
        tp_by_user.setdefault(tp.user_id, []).append(tp)

    aww_items: list[AwwReadinessItem] = []
    abhyas_count = 0
    training_done_count = 0

    for u in awws:
        u_tps = tp_by_user.get(u.user_id, [])
        status_val, suggestions, modules_total, modules_completed, recommended = evaluate_and_persist_readiness(
            db, u, asof=asof
        )
        abhyas_done = bool(u.abhyas_completed)
        if abhyas_done:
            abhyas_count += 1
        if u.training_status == "COMPLETED":
            training_done_count += 1

        aww_items.append(
            AwwReadinessItem(
                user_id=u.user_id,
                name=u.name,
                name_hi=u.name_hi,
                ward_id=u.ward_id,
                training_status=u.training_status,
                badge_on=bool(u.badge_on),
                abhyas_completed=abhyas_done,
                readiness_status=status_val,
                coaching_suggestions=suggestions,
                recommended_cases=recommended,
                modules_total=modules_total,
                modules_completed=modules_completed,
                training_progress=[
                    TrainingModuleItem(
                        module=tp.module,
                        module_name=tp.module_name,
                        attempt=tp.attempt,
                        status=tp.status,
                        completed_on=tp.completed_on,
                    )
                    for tp in u_tps
                ],
            )
        )

    db.commit()
    return SupervisorReadinessResponse(
        total_awws=len(aww_items),
        abhyas_completed_count=abhyas_count,
        training_completed_count=training_done_count,
        awws=aww_items,
    )


@api_router.get("/supervisor/awws", tags=["supervisor"])
def list_supervisor_awws(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[dict[str, Any]]:
    if current_user.role == "AWW":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Supervisor endpoint requires MUKHYA_SEVIKA or ADMIN role",
        )
    awws = db.query(User).filter(User.role == "AWW").order_by(User.ward_id.asc()).all()
    return [
        {
            "user_id": u.user_id,
            "ward_id": u.ward_id,
            "name": u.name,
            "name_hi": u.name_hi,
            "training_status": u.training_status,
        }
        for u in awws
    ]


@api_router.post("/supervisor/awws", status_code=status.HTTP_201_CREATED, tags=["supervisor"])
def appoint_or_replace_aww(
    payload: dict[str, Any] = Body(...),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    if current_user.role == "AWW":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only MUKHYA_SEVIKA or ADMIN can appoint or replace an AWW",
        )
    import secrets

    ward_id = str(payload.get("ward_id", "")).strip()
    name = str(payload.get("name", "")).strip()
    name_hi = payload.get("name_hi")
    auto_pin = bool(payload.get("auto_generate_pin", False))
    raw_pin = str(payload.get("pin") or "").strip()

    if not ward_id or not name:
        raise HTTPException(status_code=422, detail="ward_id and name are required")

    pin = f"{secrets.randbelow(9000) + 1000}" if (auto_pin or not raw_pin) else raw_pin
    if not 4 <= len(pin) <= 16:
        raise HTTPException(status_code=422, detail="PIN must be 4 to 16 characters")

    user_id = str(payload.get("user_id") or f"usr_aww_{ward_id.split('_')[-1]}_{secrets.token_hex(2)}")
    user = db.get(User, user_id)
    if user is None:
        user = User(
            user_id=user_id,
            role="AWW",
            ward_id=ward_id,
            name=name,
            name_hi=name_hi or name,
            training_status="IN_PROGRESS",
            badge_on=False,
            abhyas_completed=False,
        )
        db.add(user)
    else:
        user.ward_id = ward_id
        user.name = name
        user.name_hi = name_hi or name

    ward = db.get(Ward, ward_id)
    if ward is not None:
        ward.aww_user_id = user_id

    set_user_pin(db, user_id, pin)
    db.commit()
    return {
        "user_id": user_id,
        "ward_id": ward_id,
        "name": user.name,
        "name_hi": user.name_hi,
        "pin": pin,
    }


@api_router.post(
    "/demo/reset",
    response_model=DemoResetResponse,
    tags=["demo"],
)
def demo_reset(
    asof: date = Query(default=date(2026, 10, 15)),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> DemoResetResponse:
    if not is_demo_mode_enabled():
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Demo reset is disabled outside DEMO_MODE",
        )
    if os.getenv("DEMO_RESET_ENABLED", "true").strip().lower() not in {"1", "true", "yes"}:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Server-side demo reset is disabled for this deployment",
        )
    counts = seed_database_from_village(db, asof=asof, reset=True)
    return DemoResetResponse(status="reset", asof=asof, counts=counts)


@api_router.post(
    "/attendance/activity",
    response_model=AttendanceActivityResponse,
    tags=["attendance"],
)
def record_attendance_activity(
    payload: AttendanceActivityRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> AttendanceActivityResponse:
    require_feature("lethargy")
    child = db.get(Child, payload.child_id)
    if child is None or child.deleted_at is not None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Child not found")
    enforce_ward_scope(current_user, child.ward_id)

    now_utc = datetime.now(timezone.utc)
    is_lethargic = (
        payload.lethargic
        if payload.lethargic is not None
        else (payload.activity_state == "LETHARGIC")
    )
    if not payload.present:
        is_lethargic = False

    existing = db.get(Attendance, (payload.child_id, payload.date))
    corrected_lethargy = existing is not None and existing.lethargic and not is_lethargic
    if existing is not None:
        existing.present = payload.present
        existing.hcm_taken = payload.hcm_taken if payload.present else False
        existing.lethargic = is_lethargic
        existing.deleted_at = None
        existing.updated_at = now_utc
        existing.version = (existing.version or 1) + 1
    else:
        db.add(
            Attendance(
                child_id=payload.child_id,
                date=payload.date,
                attendance_id=f"att_{uuid.uuid4().hex[:10]}",
                ward_id=child.ward_id,
                centre_day_id=f"cd_{child.ward_id}_{payload.date.isoformat()}",
                present=payload.present,
                hcm_taken=payload.hcm_taken if payload.present else False,
                lethargic=is_lethargic,
                client_uuid=payload.client_uuid or str(uuid.uuid4()),
                updated_at=now_utc,
                version=1,
            )
        )
    db.flush()

    risk_history = None
    if corrected_lethargy:
        risk_history = [
            row for row in db.query(Risk).filter(Risk.child_id == payload.child_id, Risk.asof <= payload.date).all()
            if row.asof < payload.date or row.l1_class == "SAM" or "DANGER_SIGN" not in (row.l2_flags or [])
        ]
    risk_obj, _ = evaluate_child_risk(db, payload.child_id, payload.date, persist=True, risk_history=risk_history)
    danger = "DANGER_SIGN" in (risk_obj.l2_flags or [])
    if not danger:
        # Close any open DANGER_SIGN action created on same-day undo
        open_ds = (
            db.query(Action)
            .filter(
                Action.child_id == payload.child_id,
                Action.trigger == "DANGER_SIGN",
                Action.status == ActionStatus.OPEN.value,
                Action.deleted_at.is_(None),
            )
            .all()
        )
        for act in open_ds:
            act.status = ActionStatus.RE_MEASURED.value
            act.resolved_at = now_utc
            act.updated_at = now_utc
            act.version = (act.version or 1) + 1

    db.commit()
    return AttendanceActivityResponse(
        child_id=payload.child_id,
        date=payload.date,
        present=payload.present,
        lethargic=is_lethargic,
        activity_state="LETHARGIC" if is_lethargic else payload.activity_state,
        danger_sign_triggered=danger,
        tier=risk_obj.tier,
        l2_flags=risk_obj.l2_flags or [],
        referral_prompt_hi="बच्चे को आज ही ANM/PHC में दिखाएं।" if danger else None,
        referral_prompt_en="Refer child to ANM/PHC today." if danger else None,
    )


def _build_child_vaccines_response(
    db: Session,
    child: Child,
    eval_date: date,
    risk_tier: Optional[Tier] = None,
) -> ChildVaccinesResponse:
    imm_rows = (
        db.query(Immunisation)
        .filter(
            Immunisation.child_id == child.child_id,
            Immunisation.deleted_at.is_(None),
        )
        .all()
    )
    items = evaluate_child_schedule(child.dob, imm_rows, eval_date)
    overdue_n = sum(1 for i in items if i["status"] == ImmunisationStatus.OVERDUE.value)
    due_n = sum(1 for i in items if i["status"] == ImmunisationStatus.DUE.value)
    given_n = sum(1 for i in items if i["status"] == ImmunisationStatus.GIVEN.value)
    upcoming_n = sum(1 for i in items if i["status"] == ImmunisationStatus.UPCOMING.value)
    unknown_n = sum(1 for i in items if i["status"] == ImmunisationStatus.UNKNOWN.value)

    if risk_tier is None:
        latest_risk = (
            db.query(Risk)
            .filter(Risk.child_id == child.child_id)
            .order_by(Risk.asof.desc())
            .first()
        )
        if latest_risk is not None:
            risk_tier = Tier(latest_risk.tier)

    return ChildVaccinesResponse(
        child_id=child.child_id,
        asof=eval_date,
        overdue_count=overdue_n,
        due_count=due_n,
        given_count=given_n,
        upcoming_count=upcoming_n,
        unknown_count=unknown_n,
        referral_prompt_hi=(
            "ANM/आशा से टीका तिथि तय करें। परिवार को अगले VHSND में लाने को कहें।"
            if overdue_n > 0
            else None
        ),
        referral_prompt_en=(
            "Coordinate with ANM/ASHA to schedule overdue vaccines at the next VHSND."
            if overdue_n > 0
            else None
        ),
        risk_tier=risk_tier,
        schedule=[VaccineScheduleItemRead(**item) for item in items],
    )


@api_router.get(
    "/child/{child_id}/vaccines",
    response_model=ChildVaccinesResponse,
    tags=["vaccines"],
)
def get_child_vaccines(
    child_id: str,
    asof: Optional[date] = Query(default=None),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> ChildVaccinesResponse:
    require_feature("vaccines")
    child = db.get(Child, child_id)
    if child is None or child.deleted_at is not None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Child not found")
    enforce_ward_scope(current_user, child.ward_id)
    eval_date = asof or datetime.now(timezone.utc).date()
    return _build_child_vaccines_response(db, child, eval_date)


@api_router.post(
    "/child/{child_id}/vaccines",
    response_model=ChildVaccinesResponse,
    tags=["vaccines"],
)
def mark_child_vaccine(
    child_id: str,
    payload: VaccineMarkRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> ChildVaccinesResponse:
    require_feature("vaccines")
    child = db.get(Child, child_id)
    if child is None or child.deleted_at is not None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Child not found")
    enforce_ward_scope(current_user, child.ward_id)

    now_utc = datetime.now(timezone.utc)
    today = now_utc.date()
    eval_date = payload.asof or today

    given_date = payload.given
    if payload.status == ImmunisationStatus.GIVEN and given_date is None:
        given_date = today
    if given_date is not None and given_date > today:
        raise HTTPException(
            status_code=422,
            detail="Given date cannot be in the future",
        )

    sched_by_code = {d["dose_code"]: d for d in load_uip_schedule()}
    dose_meta = sched_by_code.get(payload.vaccine)
    computed_due = (
        child.dob + timedelta(days=int(dose_meta.get("due_days", 0)))
        if dose_meta and child.dob
        else (given_date or today)
    )

    existing = db.get(Immunisation, (child_id, payload.vaccine))
    if existing is not None:
        existing.given = given_date
        existing.status = payload.status.value
        existing.source = payload.source.value
        existing.recorded_by = current_user.user_id
        existing.deleted_at = None
        existing.updated_at = now_utc
        existing.version = (existing.version or 1) + 1
        if payload.client_uuid:
            existing.client_uuid = payload.client_uuid
    else:
        db.add(
            Immunisation(
                child_id=child_id,
                vaccine=payload.vaccine,
                imm_id=f"imm_{uuid.uuid4().hex[:10]}",
                ward_id=child.ward_id,
                dose_name=dose_meta.get("vaccine_name") if dose_meta else payload.vaccine,
                due_age_months=dose_meta.get("due_age_months") if dose_meta else None,
                due=computed_due,
                given=given_date,
                status=payload.status.value,
                source=payload.source.value,
                recorded_by=current_user.user_id,
                client_uuid=payload.client_uuid or str(uuid.uuid4()),
                updated_at=now_utc,
                version=1,
            )
        )
    db.flush()

    risk_obj, _ = evaluate_child_risk(db, child_id, eval_date, persist=True)
    db.commit()
    return _build_child_vaccines_response(
        db,
        child,
        eval_date,
        risk_tier=Tier(risk_obj.tier),
    )


@api_router.post(
    "/vhsnd/session",
    response_model=VhsndSessionRead,
    status_code=status.HTTP_201_CREATED,
    tags=["vhsnd"],
)
def start_vhsnd_session(
    payload: VhsndSessionCreate = Body(default_factory=VhsndSessionCreate),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> VhsndSessionRead:
    require_feature("vhsnd")
    scoped_ward = enforce_ward_scope(current_user, payload.ward_id) or payload.ward_id or current_user.ward_id
    if not scoped_ward:
        raise HTTPException(status_code=422, detail="ward_id is required to start a VHSND session")

    if payload.client_uuid:
        existing = db.query(VhsndSession).filter(VhsndSession.client_uuid == payload.client_uuid).first()
        if existing is not None:
            return VhsndSessionRead.model_validate(existing)

    now_utc = datetime.now(timezone.utc)
    sess_date = payload.session_date or now_utc.date()
    due_list = build_vhsnd_due_list(db, ward_id=scoped_ward, asof=sess_date)

    sess = VhsndSession(
        session_id=f"ses_{uuid.uuid4().hex[:10]}",
        ward_id=scoped_ward,
        session_date=sess_date,
        started_at=now_utc,
        ended_at=None,
        n_due=len(due_list),
        n_measured=0,
        n_absent=0,
        mode=payload.mode,
        client_uuid=payload.client_uuid or str(uuid.uuid4()),
        updated_at=now_utc,
        version=1,
    )
    db.add(sess)
    db.commit()
    db.refresh(sess)
    return VhsndSessionRead.model_validate(sess)


@api_router.get(
    "/vhsnd/due",
    response_model=VhsndDueResponse,
    tags=["vhsnd"],
)
def get_vhsnd_due(
    ward_id: Optional[str] = Query(default=None),
    asof: Optional[date] = Query(default=None),
    session_id: Optional[str] = Query(default=None),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> VhsndDueResponse:
    require_feature("vhsnd")
    scoped_ward = enforce_ward_scope(current_user, ward_id) or ward_id or current_user.ward_id
    if not scoped_ward:
        raise HTTPException(status_code=422, detail="ward_id is required")

    sess_date: Optional[date] = None
    if session_id:
        sess = db.get(VhsndSession, session_id)
        if sess is None or sess.deleted_at is not None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="VHSND session not found")
        enforce_ward_scope(current_user, sess.ward_id)
        scoped_ward = sess.ward_id
        sess_date = sess.session_date

    eval_date = asof or sess_date or datetime.now(timezone.utc).date()
    due_children = build_vhsnd_due_list(
        db=db,
        ward_id=scoped_ward,
        asof=eval_date,
        session_id=session_id,
        session_date=sess_date,
    )
    return VhsndDueResponse(
        ward_id=scoped_ward,
        asof=eval_date,
        session_id=session_id,
        due_count=len(due_children),
        children=due_children,
    )


@api_router.post(
    "/vhsnd/session/{session_id}/close",
    response_model=VhsndSessionCloseResponse,
    tags=["vhsnd"],
)
def close_vhsnd_session(
    session_id: str,
    payload: Optional[VhsndSessionCloseRequest] = Body(default=None),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> VhsndSessionCloseResponse:
    require_feature("vhsnd")
    sess = db.get(VhsndSession, session_id)
    if sess is None or sess.deleted_at is not None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="VHSND session not found")
    enforce_ward_scope(current_user, sess.ward_id)

    now_utc = datetime.now(timezone.utc)
    sess_meas = (
        db.query(Measurement)
        .filter(
            Measurement.session_id == session_id,
            Measurement.deleted_at.is_(None),
        )
        .all()
    )
    measured_count = len({m.child_id for m in sess_meas})
    if payload and payload.n_measured is not None:
        measured_count = max(measured_count, payload.n_measured)

    absent_count = (
        db.query(Attendance)
        .filter(
            Attendance.ward_id == sess.ward_id,
            Attendance.date == sess.session_date,
            Attendance.present.is_(False),
            Attendance.deleted_at.is_(None),
        )
        .count()
    )
    if payload and payload.n_absent is not None:
        absent_count = max(absent_count, payload.n_absent)

    meas_ids = [m.meas_id for m in sess_meas]
    l0_flagged = (
        db.query(MeasurementAudit)
        .filter(
            MeasurementAudit.meas_id.in_(meas_ids),
            MeasurementAudit.guardian_msg.is_not(None),
        )
        .count()
        if meas_ids
        else 0
    )
    new_flags = sum(1 for m in sess_meas if m.tier in ("YELLOW", "RED"))

    sess.ended_at = (payload.ended_at if payload and payload.ended_at else None) or sess.ended_at or now_utc
    sess.n_measured = measured_count
    sess.n_absent = absent_count
    sess.updated_at = now_utc
    sess.version = (sess.version or 1) + 1
    db.commit()
    db.refresh(sess)

    return VhsndSessionCloseResponse(
        session=VhsndSessionRead.model_validate(sess),
        l0_flagged_count=l0_flagged,
        new_flags_count=new_flags,
    )


@api_router.get(
    "/supervisor/visits/summary",
    response_model=SupervisorVisitsSummaryResponse,
    tags=["supervisor", "visits"],
)
def get_supervisor_visits_summary(
    ward_id: Optional[str] = Query(default=None),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> SupervisorVisitsSummaryResponse:
    require_feature("gps")
    _require_supervisor(current_user)

    ward_q = db.query(Ward).order_by(Ward.ward_no.asc(), Ward.ward_id.asc())
    if ward_id:
        ward_q = ward_q.filter(Ward.ward_id == ward_id)
    wards = ward_q.all()

    visit_q = db.query(Visit).filter(Visit.deleted_at.is_(None))
    if ward_id:
        visit_q = visit_q.filter(Visit.ward_id == ward_id)
    visits = visit_q.all()

    by_ward: dict[str, list[Visit]] = {}
    for v in visits:
        if v.ward_id:
            by_ward.setdefault(v.ward_id, []).append(v)

    ward_items: list[SupervisorVisitWardItem] = []
    tot_all = 0
    tot_ver = 0
    tot_near = 0
    tot_unv = 0

    for w in wards:
        w_visits = by_ward.get(w.ward_id, [])
        n_total = len(w_visits)
        n_ver = sum(1 for v in w_visits if v.gps_status == "VERIFIED")
        n_near = sum(1 for v in w_visits if v.gps_status == "NEAR")
        n_unv = n_total - n_ver - n_near
        pct = round((n_ver * 100.0) / n_total, 1) if n_total > 0 else 0.0
        ward_items.append(
            SupervisorVisitWardItem(
                ward_id=w.ward_id,
                ward_no=w.ward_no,
                ward_name=w.name,
                aww_user_id=w.aww_user_id,
                total_visits=n_total,
                verified_count=n_ver,
                near_count=n_near,
                unverified_count=n_unv,
                verified_pct=pct,
                coaching_count=sum(1 for v in w_visits if v.gps_coaching),
            )
        )
        tot_all += n_total
        tot_ver += n_ver
        tot_near += n_near
        tot_unv += n_unv

    tot_pct = round((tot_ver * 100.0) / tot_all, 1) if tot_all > 0 else 0.0
    return SupervisorVisitsSummaryResponse(
        coaching_count=sum(item.coaching_count for item in ward_items),
        total_visits=tot_all,
        verified_count=tot_ver,
        near_count=tot_near,
        unverified_count=tot_unv,
        verified_pct=tot_pct,
        wards=ward_items,
    )


def _resolve_cluster_ward_id(db: Session, signal_id: str) -> str:
    if db.get(Ward, signal_id) is not None:
        return signal_id
    # Support sig_<ward_id>_... or ward_X embedded in signal_id
    for w in db.query(Ward).all():
        if w.ward_id in signal_id:
            return w.ward_id
    raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Cluster signal ward not found")


@api_router.get(
    "/supervisor/clusters",
    response_model=list[ClusterSignalStatusItem],
    tags=["supervisor", "cluster"],
)
def list_supervisor_clusters(
    week: Optional[str] = Query(default=None),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[ClusterSignalStatusItem]:
    require_feature("cluster")
    _require_supervisor(current_user)
    from app.services.cluster import detect_ward_cluster

    wards = db.query(Ward).order_by(Ward.ward_no.asc(), Ward.ward_id.asc()).all()
    items: list[ClusterSignalStatusItem] = []
    for w in wards:
        res = detect_ward_cluster(db, w.ward_id, week=week)
        items.append(
            ClusterSignalStatusItem(
                signal_id=f"sig_{w.ward_id}_{res['week']}",
                **res,
            )
        )
    return items


@api_router.post(
    "/supervisor/clusters/{signal_id}/investigate",
    response_model=ClusterInvestigateResponse,
    tags=["supervisor", "cluster"],
)
def investigate_supervisor_cluster(
    signal_id: str,
    week: Optional[str] = Query(default=None),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> ClusterInvestigateResponse:
    require_feature("cluster")
    _require_supervisor(current_user)
    from app.services.cluster_agent import investigate_cluster

    ward_id = _resolve_cluster_ward_id(db, signal_id)
    res = investigate_cluster(db, ward_id, week=week)
    return ClusterInvestigateResponse(**res)


@api_router.post(
    "/supervisor/clusters/{signal_id}/ask",
    response_model=ClusterInvestigateResponse,
    tags=["supervisor", "cluster"],
)
def ask_supervisor_cluster(
    signal_id: str,
    payload: ClusterAskRequest,
    week: Optional[str] = Query(default=None),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> ClusterInvestigateResponse:
    require_feature("cluster")
    _require_supervisor(current_user)
    from app.services.cluster_agent import investigate_cluster

    ward_id = _resolve_cluster_ward_id(db, signal_id)
    res = investigate_cluster(db, ward_id, week=week, question_hi=payload.question_hi)
    return ClusterInvestigateResponse(**res)


def _date_str_to_iso_week(val: Optional[str]) -> Optional[str]:
    if not val:
        return None
    s = str(val).strip()
    if len(s) >= 7 and "-W" in s:
        return s[:8]
    try:
        d = date.fromisoformat(s[:10])
        iso = d.isocalendar()
        return f"{iso.year}-W{iso.week:02d}"
    except ValueError:
        return None


@api_router.get("/replay/frames", tags=["replay"])
def get_replay_frames(
    ward_id: Optional[str] = Query(default=None),
    from_date: Optional[str] = Query(default=None, alias="from"),
    to_date: Optional[str] = Query(default=None, alias="to"),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    require_feature("replay")
    if current_user.role == Role.AWW.value:
        if ward_id and ward_id != current_user.ward_id:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="forbidden_ward",
            )
        target_ward = current_user.ward_id
    else:
        target_ward = None if ward_id in (None, "", "ALL") else ward_id

    from_wk = _date_str_to_iso_week(from_date)
    to_wk = _date_str_to_iso_week(to_date)

    snap_q = db.query(RiskSnapshotWeekly, Child.ward_id).join(
        Child, RiskSnapshotWeekly.child_id == Child.child_id
    ).filter(Child.is_practice.is_(False))
    if target_ward:
        snap_q = snap_q.filter(Child.ward_id == target_ward)
    if from_wk:
        snap_q = snap_q.filter(RiskSnapshotWeekly.week >= from_wk)
    if to_wk:
        snap_q = snap_q.filter(RiskSnapshotWeekly.week <= to_wk)

    wm_q = db.query(WardMetricsWeekly)
    if target_ward:
        wm_q = wm_q.filter(WardMetricsWeekly.ward_id == target_ward)
    if from_wk:
        wm_q = wm_q.filter(WardMetricsWeekly.week >= from_wk)
    if to_wk:
        wm_q = wm_q.filter(WardMetricsWeekly.week <= to_wk)

    by_week: dict[str, dict[str, Any]] = {}
    for snap, wid in snap_q.all():
        slot = by_week.setdefault(
            snap.week,
            {
                "week": snap.week,
                "ward_id": target_ward or "SECTOR",
                "tier_counts": {"GREEN": 0, "YELLOW": 0, "RED": 0},
                "total_children": 0,
                "drift_n": 0,
                "drift_rate": 0.0,
                "cluster_flag": False,
                "thr_uptake": 0.0,
            },
        )
        t_key = snap.tier if snap.tier in ("GREEN", "YELLOW", "RED") else "GREEN"
        slot["tier_counts"][t_key] += 1
        slot["total_children"] += 1

    wm_rows = wm_q.all()
    wm_by_week: dict[str, list[WardMetricsWeekly]] = {}
    for wm in wm_rows:
        wm_by_week.setdefault(wm.week, []).append(wm)

    for wk, rows in wm_by_week.items():
        slot = by_week.setdefault(
            wk,
            {
                "week": wk,
                "ward_id": target_ward or "SECTOR",
                "tier_counts": {"GREEN": 0, "YELLOW": 0, "RED": 0},
                "total_children": 0,
                "drift_n": 0,
                "drift_rate": 0.0,
                "cluster_flag": False,
                "thr_uptake": 0.0,
            },
        )
        slot["drift_n"] = sum(int(r.drift_n or 0) for r in rows)
        slot["drift_rate"] = round(
            sum(float(r.drift_rate or 0.0) for r in rows) / max(len(rows), 1),
            4,
        )
        slot["cluster_flag"] = any(bool(r.cluster_flag) for r in rows)
        slot["thr_uptake"] = round(
            sum(float(r.thr_uptake or 0.0) for r in rows) / max(len(rows), 1),
            4,
        )

    frames = [by_week[wk] for wk in sorted(by_week.keys())]
    return {
        "ward_id": target_ward or "SECTOR",
        "from_date": from_date,
        "to_date": to_date,
        "frames": frames,
    }


@api_router.get("/impact/me", response_model=WorkerImpactRead, tags=["impact"])
def get_impact_me(
    background_tasks: BackgroundTasks,
    month: Optional[str] = Query(default=None),
    ward_id: Optional[str] = Query(default=None),
    include_story: bool = Query(default=False),
    asof: Optional[date] = Query(default=None),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> WorkerImpactRead:
    require_feature("impact")
    if current_user.role == Role.AWW.value:
        target_ward = enforce_ward_scope(current_user, ward_id)
        target_uid = current_user.user_id
    else:
        target_ward = ward_id or "ward_3"
        target_uid = None
    if include_story and month is None:
        month = (asof or datetime.now(IMPACT_STORY_TZ).date()).strftime("%Y-%m")
    metrics = compute_ward_impact(
        db, target_ward, user_id=target_uid, month=month, include_feedback=not include_story, use_llm=not include_story,
        schedule_feedback=background_tasks.add_task,
    )
    if include_story:
        metrics["story"] = ward_impact_story(
            db, target_ward, metrics["user_id"], asof, month=metrics["month"], schedule=background_tasks.add_task,
        )
    return WorkerImpactRead(**metrics)


@api_router.get("/supervisor/impact", response_model=SupervisorImpactResponse, tags=["supervisor", "impact"])
def get_supervisor_impact(
    month: Optional[str] = Query(default=None),
    ward_id: Optional[str] = Query(default=None),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> SupervisorImpactResponse:
    require_feature("impact")
    _require_supervisor(current_user)
    month_str, items = list_supervisor_impacts(db, month=month, ward_id=ward_id)
    return SupervisorImpactResponse(
        month=month_str,
        non_ranking=True,
        items=[WorkerImpactRead(**row) for row in items],
    )


@api_router.post("/supervisor/impact/{ward_id}/draft-praise", tags=["supervisor", "impact"])
def draft_supervisor_praise(
    ward_id: str,
    month: Optional[str] = Query(default=None),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict[str, str]:
    require_feature("impact")
    _require_supervisor(current_user)
    if db.get(Ward, ward_id) is None:
        raise HTTPException(status_code=404, detail="Ward not found")
    return {"praise_hi": draft_worker_praise(compute_ward_impact(db, ward_id, month=month, include_feedback=True))}


@api_router.post(
    "/supervisor/impact/{record_id}/verify",
    response_model=WorkerImpactRead,
    tags=["supervisor", "impact"],
)
def verify_supervisor_impact(
    record_id: str,
    payload: ImpactVerifyRequest = Body(default_factory=ImpactVerifyRequest),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> WorkerImpactRead:
    require_feature("impact")
    _require_supervisor(current_user)
    updated = verify_ward_impact(
        db,
        record_id=record_id,
        supervisor_user_id=current_user.user_id,
        month=payload.month,
        praise_note=payload.praise_note,
        verified_at=payload.verified_at,
    )
    return WorkerImpactRead(**updated)


@api_router.get("/content/audio_manifest", tags=["content", "sunaiye"])
def get_content_audio_manifest(
    current_user: User = Depends(get_current_user),
) -> dict[str, Any]:
    require_feature("sunaiye")
    project_root = Path(__file__).resolve().parents[4]
    scripts_path = project_root / "content" / "sunaiye_scripts.json"
    if not scripts_path.exists():
        return {"version": os.getenv("SCHEMA_VERSION", "0.1.0"), "assets": []}
    scripts = json.loads(scripts_path.read_text(encoding="utf-8"))
    assets: list[dict[str, Any]] = []
    for item in scripts:
        sid = str(item.get("script_id") or "")
        if not sid:
            continue
        has_ogg = (
            (project_root / "frontend" / "public" / "audio" / f"{sid}.ogg").exists()
            or (project_root / "content" / "audio" / f"{sid}.ogg").exists()
        )
        text_hi = str(item.get("script_hi") or "")
        est_sec = max(15, round(len(text_hi.split()) * 0.45))
        assets.append(
            {
                "audio_id": sid,
                "script_id": sid,
                "age_band": item.get("age_band"),
                "condition_tag": item.get("condition_tag"),
                "title_hi": item.get("title_hi", ""),
                "duration_s": int(item.get("duration_s") or est_sec),
                "url": f"/audio/{sid}.ogg",
                "available": has_ogg,
            }
        )
    return {
        "version": os.getenv("SCHEMA_VERSION", "0.1.0"),
        "assets": assets,
    }


@api_router.get("/content/abhyas", tags=["content", "abhyas"])
def get_content_abhyas(
    current_user: User = Depends(get_current_user),
) -> dict[str, Any]:
    require_feature("abhyas")
    project_root = Path(__file__).resolve().parents[4]
    abhyas_path = project_root / "content" / "abhyas_cases.json"
    if not abhyas_path.exists():
        return {"practice_cases": [], "spot_the_error_quiz": []}
    return json.loads(abhyas_path.read_text(encoding="utf-8"))


@api_router.get("/content/foods", tags=["content", "foods"])
def get_content_foods(
    age_months: Optional[float] = Query(default=None, ge=0, le=72),
    tag: Optional[str] = Query(default=None),
    current_user: User = Depends(get_current_user),
) -> dict[str, Any]:
    require_feature("foods")
    project_root = Path(__file__).resolve().parents[4]
    foods_path = project_root / "content" / "food_items.json"
    if not foods_path.exists():
        return {"items": []}
    items = json.loads(foods_path.read_text(encoding="utf-8"))
    if age_months is not None:
        items = [
            f
            for f in items
            if float(f.get("min_months", 0)) <= age_months <= float(f.get("max_months", 72))
        ]
    if tag:
        t_up = tag.strip().upper()
        items = [f for f in items if t_up in [str(x).upper() for x in f.get("tags", [])]]
    return {"items": items}


@api_router.get("/content/vaccines", tags=["content", "vaccines"])
def get_content_vaccines(
    current_user: User = Depends(get_current_user),
) -> list[dict[str, Any]]:
    require_feature("vaccines")
    return load_uip_schedule()


@api_router.post("/child/{child_id}/whatif", response_model=WhatIfResponse, tags=["risk", "whatif"])
def simulate_child_whatif(
    child_id: str,
    payload: WhatIfRequest,
    asof: date = Query(default=date(2026, 10, 15)),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> WhatIfResponse:
    require_feature("whatif")
    child = db.get(Child, child_id)
    if child is None or child.deleted_at is not None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Child not found")
    enforce_ward_scope(current_user, child.ward_id)

    meas_rows = (
        db.query(Measurement)
        .filter(
            Measurement.child_id == child_id,
            Measurement.deleted_at.is_(None),
            Measurement.date <= asof,
        )
        .order_by(Measurement.date.desc())
        .all()
    )
    latest = meas_rows[0] if meas_rows else None
    if latest is None:
        res = compute_whatif_simulation(None, payload.model_dump())
        return WhatIfResponse(**res)

    prev = meas_rows[1] if len(meas_rows) > 1 else None
    prev2 = meas_rows[2] if len(meas_rows) > 2 else None
    wt_gain_1m = round(float(latest.weight_kg - prev.weight_kg), 3) if prev else None
    wt_gain_2m = round(float(latest.weight_kg - prev2.weight_kg), 3) if prev2 else wt_gain_1m

    thr_rows = (
        db.query(Thr)
        .filter(Thr.child_id == child_id, Thr.period <= asof.strftime("%Y-%m"))
        .all()
    )
    thr_missed_family = sum(
        1 for t in thr_rows if not t.collected and t.miss_reason and t.miss_reason != "STOCKOUT"
    )
    att_rows = (
        db.query(Attendance)
        .filter(
            Attendance.child_id == child_id,
            Attendance.deleted_at.is_(None),
            Attendance.date <= asof,
        )
        .order_by(Attendance.date.desc())
        .limit(10)
        .all()
    )
    absent_cnt = sum(1 for a in att_rows if not a.present)
    att_rate = (len(att_rows) - absent_cnt) / len(att_rows) if att_rows else 1.0

    cutoff_60 = asof - timedelta(days=60)
    ill_rows = (
        db.query(Illness)
        .filter(
            Illness.child_id == child_id,
            Illness.deleted_at.is_(None),
            Illness.start <= asof,
            Illness.start >= cutoff_60,
        )
        .all()
    )
    imm_rows = (
        db.query(Immunisation)
        .filter(Immunisation.child_id == child_id, Immunisation.deleted_at.is_(None))
        .all()
    )
    overdue_cnt = sum(
        1 for im in evaluate_child_schedule(child.dob, imm_rows, asof) if im["status"] == "OVERDUE"
    )

    from app.models.core import Household

    hh = db.get(Household, child.household_id)
    sanitation_imp = (
        1
        if (hh and str(hh.sanitation or "").upper() in {"IMPROVED", "FLUSH", "TOILET", "YES", "1", "TRUE"})
        else (1 if (hh and hh.sanitation is None and hh.wealth_q >= 3) else 0)
    )
    water_safe = (
        1
        if (hh and str(hh.water_src or "").upper() in {"PIPED", "TAP", "SAFE", "HANDPUMP_COVERED", "YES", "1", "TRUE"})
        else (1 if (hh and hh.water_src is None and hh.wealth_q >= 2) else 0)
    )
    base_features = {
        "age_days": latest.age_days,
        "sex": 1 if str(child.sex).upper() == "M" else 0,
        "lbw": 1 if child.lbw else 0,
        "migrant_flag": 1 if (child.migrant_flag or (hh and hh.migrant_flag)) else 0,
        "wealth_quintile": hh.wealth_q if hh else 2,
        "sanitation_improved": sanitation_imp,
        "water_safe": water_safe,
        "bpl_card": 1 if (hh and hh.bpl_card) else 0,
        "weight_kg": latest.weight_kg,
        "len_ht_cm": latest.len_ht_cm,
        "muac_cm": latest.muac_cm,
        "oedema": 1 if latest.oedema else 0,
        "z_wfh": latest.z_wfh,
        "z_wfa": latest.z_wfa,
        "z_hfa": latest.z_hfa,
        "wt_gain_1m": wt_gain_1m,
        "wt_gain_2m": wt_gain_2m,
        "z_wfh_delta_1m": round(float(latest.z_wfh - prev.z_wfh), 3)
        if prev and latest.z_wfh is not None and prev.z_wfh is not None
        else None,
        "flatline_2m": 1 if (wt_gain_1m is not None and wt_gain_1m <= 0.1 and (latest.age_days / 30.4375) < 24) else 0,
        "thr_missed_streak_family": thr_missed_family,
        "hcm_attendance_rate": att_rate,
        "hcm_missed_streak": absent_cnt,
        "diarrhoea_14d": 1 if any(i.type == "DIARRHOEA" for i in ill_rows) else 0,
        "fever_14d": 1 if any(i.type == "FEVER" for i in ill_rows) else 0,
        "illness_count_60d": len(ill_rows),
        "vaccines_overdue_cnt": overdue_cnt,
        "season": 2.0,
    }
    res = compute_whatif_simulation(base_features, payload.model_dump())
    return WhatIfResponse(**res)


@api_router.get("/about/ai")
def about_ai() -> dict[str, Any]:
    """Consolidated AI transparency, live gateway status, redacted payload, and Model Card."""
    from app.services.llm_gateway import get_about_ai_payload

    return get_about_ai_payload()


@api_router.get(
    "/ward/{ward_id}/beneficiaries",
    tags=["beneficiaries"],
)
def get_ward_beneficiaries(
    ward_id: str,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    """Return isolated maternal beneficiaries + child count for a ward (never mixed into child WHO scoring)."""
    from app.models.core import MaternalBeneficiary
    from app.schemas.risk import MaternalBeneficiaryRead

    scoped_ward = enforce_ward_scope(current_user, ward_id) or ward_id
    maternal_rows = (
        db.query(MaternalBeneficiary)
        .filter(MaternalBeneficiary.ward_id == scoped_ward)
        .order_by(MaternalBeneficiary.id.asc())
        .all()
    )
    children_count = (
        db.query(Child)
        .filter(
            Child.ward_id == scoped_ward,
            Child.deleted_at.is_(None),
            Child.is_practice.is_(False),
        )
        .count()
    )
    return {
        "ward_id": scoped_ward,
        "maternal_beneficiaries": [
            MaternalBeneficiaryRead.model_validate(m).model_dump() for m in maternal_rows
        ],
        "maternal_count": len(maternal_rows),
        "children_count": children_count,
        "total_count": len(maternal_rows) + children_count,
    }


@api_router.get("/lactating-mothers")
def list_lactating_mothers_endpoint() -> list[dict[str, Any]]:
    """List all Lactating Mothers with computed postpartum triage status."""
    from app.services.lactating_mothers import list_lactating_mothers

    return list_lactating_mothers()


@api_router.get("/lactating-mothers/{mother_id}")
def get_lactating_mother_endpoint(mother_id: str) -> dict[str, Any]:
    """Get a single Lactating Mother profile."""
    from app.services.lactating_mothers import get_lactating_mother

    row = get_lactating_mother(mother_id)
    if not row:
        raise HTTPException(status_code=404, detail="Lactating mother not found")
    return row


@api_router.patch("/lactating-mothers/{mother_id}")
def update_lactating_mother_endpoint(
    mother_id: str,
    payload: dict[str, Any] = Body(...),
) -> dict[str, Any]:
    """Update vitals, PNC visits, breastfeeding support, nutrition, or danger signs."""
    from app.schemas.lactating_mothers import LactatingMotherUpdate
    from app.services.lactating_mothers import update_lactating_mother

    validated = LactatingMotherUpdate(**payload)
    row = update_lactating_mother(mother_id, validated.model_dump(exclude_none=True))
    if not row:
        raise HTTPException(status_code=404, detail="Lactating mother not found")
    return row


@api_router.get("/pregnant-women")
def list_pregnant_women_endpoint(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[dict[str, Any]]:
    from app.services.pregnant_women import list_pregnant_women

    _require_supervisor(current_user)
    return list_pregnant_women(db)


@api_router.get("/pregnant-women/{woman_id}")
def get_pregnant_woman_endpoint(
    woman_id: str,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    from app.services.pregnant_women import get_pregnant_woman

    _require_supervisor(current_user)
    row = get_pregnant_woman(db, woman_id)
    if not row:
        raise HTTPException(status_code=404, detail="Pregnant woman not found")
    return row
