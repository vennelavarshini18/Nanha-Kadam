"""Idempotent database loader for Nanha Kadam synthetic village data."""

from __future__ import annotations

import argparse
from datetime import date, datetime, time, timezone
from pathlib import Path
import sys
import uuid

import pandas as pd
from sqlalchemy import delete, event, inspect, text
from sqlalchemy.engine import Engine
from sqlalchemy.orm import Session

BACKEND_DIR = Path(__file__).resolve().parents[1]
REPO_ROOT = BACKEND_DIR.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

import app.models  # noqa: F401, E402
from app.db.session import SessionLocal, engine  # noqa: E402
from app.models import (  # noqa: E402
    Action,
    Alert,
    AshaNote,
    Attendance,
    CentreDay,
    Child,
    CounsellingPlay,
    Facility,
    GpsPing,
    Household,
    Illness,
    Immunisation,
    Measurement,
    MeasurementAudit,
    Referral,
    ReferralEvent,
    Risk,
    RiskReason,
    RiskSnapshotWeekly,
    SchemaMeta,
    Share,
    Thr,
    ThrMovement,
    ThrStock,
    TrainingProgress,
    User,
    Village,
    Visit,
    VoiceLog,
    Ward,
    WardMetricsWeekly,
    WorkerImpactMonthly,
)

EXPECTED_SCHEMA_VERSION = "0.1.0"

REVERSE_TOPOLOGICAL_MODELS = [
    WorkerImpactMonthly,
    WardMetricsWeekly,
    RiskSnapshotWeekly,
    ThrMovement,
    CounsellingPlay,
    Share,
    ReferralEvent,
    GpsPing,
    VoiceLog,
    MeasurementAudit,
    RiskReason,
    Risk,
    Action,
    Alert,
    Referral,
    TrainingProgress,
    AshaNote,
    Visit,
    Immunisation,
    Illness,
    Thr,
    Attendance,
    Measurement,
    ThrStock,
    CentreDay,
    Child,
    Household,
    Facility,
    User,
    Ward,
    Village,
]


def enable_sqlite_fk(db_engine: Engine) -> None:
    """Enforce SQLite foreign key constraints on every connection."""
    if db_engine.dialect.name == "sqlite":

        @event.listens_for(db_engine, "connect")
        def _set_sqlite_pragma(dbapi_connection, _connection_record) -> None:
            cursor = dbapi_connection.cursor()
            cursor.execute("PRAGMA foreign_keys=ON")
            cursor.close()


def _det_uuid(seed: int, table: str, key: str) -> str:
    return str(uuid.uuid5(uuid.NAMESPACE_DNS, f"{seed}:{table}:{key}"))


def _parse_date(val) -> date | None:
    if val is None or pd.isna(val):
        return None
    if isinstance(val, date) and not isinstance(val, datetime):
        return val
    return date.fromisoformat(str(val)[:10])


def _parse_dt(val, fallback_asof: date) -> datetime:
    if val is None or pd.isna(val):
        return datetime.combine(fallback_asof, time(0, 0), tzinfo=timezone.utc)
    s = str(val).strip()
    if s.endswith("Z"):
        s = s[:-1] + "+00:00"
    dt = datetime.fromisoformat(s)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def _opt_str(val) -> str | None:
    if val is None or pd.isna(val):
        return None
    return str(val)


def _opt_float(val, ndigits: int | None = None) -> float | None:
    if val is None or pd.isna(val):
        return None
    f = float(val)
    return round(f, ndigits) if ndigits is not None else f


def _sync_fields(seed: int, table: str, pk: str, updated_at: datetime) -> dict:
    return {
        "client_uuid": _det_uuid(seed, table, pk),
        "updated_at": updated_at,
        "version": 1,
        "deleted_at": None,
    }


def _read_parquet(village_dir: Path, filename: str) -> pd.DataFrame:
    path = village_dir / filename
    if "hidden_truth" in str(path):
        raise RuntimeError("Refusing to read from hidden_truth directory.")
    if not path.exists():
        raise FileNotFoundError(f"Missing required Parquet file: {path}")
    return pd.read_parquet(path)


def _verify_schema_meta(session: Session, asof: date) -> None:
    insp = inspect(session.connection())
    if "truth" in insp.get_table_names():
        raise RuntimeError("Forbidden 'truth' table detected in application database.")
    meta = session.get(SchemaMeta, "schema_version")
    if meta is None:
        session.add(
            SchemaMeta(
                key="schema_version",
                value=EXPECTED_SCHEMA_VERSION,
                applied_at=datetime.combine(asof, time(0, 0), tzinfo=timezone.utc),
            )
        )
    elif meta.value != EXPECTED_SCHEMA_VERSION:
        raise RuntimeError(
            f"Schema version mismatch: expected {EXPECTED_SCHEMA_VERSION}, got {meta.value}"
        )


def reset_database(session: Session) -> None:
    """Delete all application rows in reverse topological order."""
    for model in REVERSE_TOPOLOGICAL_MODELS:
        session.execute(delete(model))
    session.flush()


def load_synth_data(
    session: Session,
    village_dir: Path,
    seed: int,
    asof: date,
    reset: bool = False,
) -> dict[str, int]:
    """Load P1's village Parquet files in strict topological order."""
    if reset:
        reset_database(session)

    _verify_schema_meta(session, asof)
    default_ts = datetime.combine(asof, time(0, 0), tzinfo=timezone.utc)
    counts: dict[str, int] = {}

    # 1. village
    df = _read_parquet(village_dir, "village.parquet")
    session.add_all(
        [
            Village(
                village_id=str(r.village_id),
                name=str(r.name),
                name_hi=_opt_str(getattr(r, "name_hi", None)),
                block=str(r.block),
                district=str(r.district),
                state=str(r.state),
                lat=_opt_float(getattr(r, "lat", None)),
                lng=_opt_float(getattr(r, "lng", None)),
            )
            for r in df.itertuples(index=False)
        ]
    )
    session.flush()
    counts["village"] = len(df)

    # 2. ward
    df = _read_parquet(village_dir, "ward.parquet")
    session.add_all(
        [
            Ward(
                ward_id=str(r.ward_id),
                village_id=str(r.village_id),
                ward_no=int(r.ward_no),
                name=_opt_str(getattr(r, "name", None)),
                name_hi=_opt_str(getattr(r, "name_hi", None)),
                is_hero=bool(r.is_hero),
                awc_code=_opt_str(getattr(r, "awc_code", None)),
                aww_user_id=_opt_str(getattr(r, "aww_user_id", None)),
            )
            for r in df.itertuples(index=False)
        ]
    )
    session.flush()
    counts["ward"] = len(df)

    # 3. users
    role_map = {"SUPERVISOR": "MUKHYA_SEVIKA"}
    df = _read_parquet(village_dir, "users.parquet")
    session.add_all(
        [
            User(
                user_id=str(r.user_id),
                role=role_map.get(str(r.role).upper(), str(r.role).upper()),
                ward_id=_opt_str(getattr(r, "ward_id", None)),
                name=str(r.name),
                name_hi=_opt_str(getattr(r, "name_hi", None)),
                joined_on=_parse_date(getattr(r, "joined_on", None)),
                training_status=str(getattr(r, "training_status", "NOT_STARTED")),
                badge_on=bool(getattr(r, "badge_on", getattr(r, "abhyas_completed", False))),
                abhyas_completed=bool(getattr(r, "abhyas_completed", False)),
                phone_masked=_opt_str(getattr(r, "phone_masked", None)),
            )
            for r in df.itertuples(index=False)
        ]
    )
    session.flush()
    counts["users"] = len(df)

    # 4. facility
    df = _read_parquet(village_dir, "facility.parquet")
    session.add_all(
        [
            Facility(
                facility_id=str(r.facility_id),
                type=str(getattr(r, "type", getattr(r, "facility_type", "AWC"))),
                name=str(r.name),
                name_hi=_opt_str(getattr(r, "name_hi", None)),
                ward_id=_opt_str(getattr(r, "ward_id", None)),
                village_id=_opt_str(getattr(r, "village_id", None)),
                capacity_beds=(
                    int(r.capacity_beds)
                    if getattr(r, "capacity_beds", None) is not None
                    and not pd.isna(r.capacity_beds)
                    else None
                ),
                lat=_opt_float(getattr(r, "lat", None)),
                lng=_opt_float(getattr(r, "lng", None)),
            )
            for r in df.itertuples(index=False)
        ]
    )
    session.flush()
    counts["facility"] = len(df)

    # 5. households
    df = _read_parquet(village_dir, "households.parquet")
    session.add_all(
        [
            Household(
                household_id=str(r.household_id),
                ward_id=str(r.ward_id),
                lat=_opt_float(getattr(r, "lat", None)),
                lng=_opt_float(getattr(r, "lng", None)),
                wealth_q=int(getattr(r, "wealth_q", getattr(r, "wealth_quintile", 3))),
                mother_edu=_opt_str(getattr(r, "mother_edu", None)),
                water_src=_opt_str(
                    getattr(
                        r,
                        "water_src",
                        "SAFE" if getattr(r, "water_safe", False) else "UNSAFE",
                    )
                ),
                sanitation=_opt_str(
                    getattr(
                        r,
                        "sanitation",
                        "IMPROVED"
                        if getattr(r, "sanitation_improved", False)
                        else "UNIMPROVED",
                    )
                ),
                migrant_flag=bool(
                    getattr(r, "migrant_flag", getattr(r, "migrant_season", False))
                ),
                head_name=_opt_str(getattr(r, "head_name", None)),
                head_name_hi=_opt_str(getattr(r, "head_name_hi", None)),
                bpl_card=(
                    bool(r.bpl_card)
                    if getattr(r, "bpl_card", None) is not None
                    and not pd.isna(r.bpl_card)
                    else None
                ),
                created_at=_parse_dt(getattr(r, "created_at", None), asof),
            )
            for r in df.itertuples(index=False)
        ]
    )
    session.flush()
    counts["households"] = len(df)

    # 6. children
    df = _read_parquet(village_dir, "children.parquet")
    session.add_all(
        [
            Child(
                child_id=str(r.child_id),
                household_id=str(r.household_id),
                ward_id=str(r.ward_id),
                name=_opt_str(getattr(r, "name", None)),
                name_hi=_opt_str(getattr(r, "name_hi", None)),
                dob=_parse_date(r.dob),
                sex=str(r.sex).upper(),
                birth_wt_kg=_opt_float(getattr(r, "birth_wt_kg", None), 1),
                lbw=bool(r.lbw),
                ebf_months=(
                    int(r.ebf_months)
                    if getattr(r, "ebf_months", None) is not None
                    and not pd.isna(r.ebf_months)
                    else None
                ),
                comp_feed_start_m=(
                    int(r.comp_feed_start_m)
                    if getattr(r, "comp_feed_start_m", None) is not None
                    and not pd.isna(r.comp_feed_start_m)
                    else None
                ),
                migrant_flag=bool(getattr(r, "migrant_flag", False)),
                is_scripted=bool(r.is_scripted),
                is_practice=bool(r.is_practice),
                synth_batch=_opt_str(getattr(r, "synth_batch", "village")),
                enrolled_at=_parse_dt(getattr(r, "enrolled_at", None), asof),
                status=_opt_str(getattr(r, "status", "ACTIVE")),
                **_sync_fields(
                    seed,
                    "children",
                    str(r.child_id),
                    _parse_dt(getattr(r, "enrolled_at", None), asof),
                ),
            )
            for r in df.itertuples(index=False)
        ]
    )
    session.flush()
    counts["children"] = len(df)

    # 7. centre_day, thr_stock
    df = _read_parquet(village_dir, "centre_day.parquet")
    session.add_all(
        [
            CentreDay(
                ward_id=str(r.ward_id),
                date=_parse_date(r.date),
                centre_day_id=_opt_str(getattr(r, "centre_day_id", None)),
                open=bool(r.open),
                hcm_planned=(
                    int(r.hcm_planned)
                    if getattr(r, "hcm_planned", None) is not None
                    and not pd.isna(r.hcm_planned)
                    else None
                ),
                hcm_served=(
                    int(r.hcm_served)
                    if getattr(r, "hcm_served", None) is not None
                    and not pd.isna(r.hcm_served)
                    else None
                ),
                closed_reason=_opt_str(
                    getattr(r, "closed_reason", getattr(r, "close_reason", None))
                ),
            )
            for r in df.itertuples(index=False)
        ]
    )
    counts["centre_day"] = len(df)

    df = _read_parquet(village_dir, "thr_stock.parquet")
    session.add_all(
        [
            ThrStock(
                ward_id=str(r.ward_id),
                month=str(getattr(r, "month", str(r.date)[:7])),
                stock_id=_opt_str(getattr(r, "stock_id", None)),
                month_idx=(
                    int(r.month_idx)
                    if getattr(r, "month_idx", None) is not None
                    and not pd.isna(r.month_idx)
                    else None
                ),
                opening_packets=(
                    int(r.opening_packets)
                    if getattr(r, "opening_packets", None) is not None
                    and not pd.isna(r.opening_packets)
                    else None
                ),
                received=int(getattr(r, "received", getattr(r, "received_packets", 0))),
                issued=int(getattr(r, "issued", getattr(r, "distributed_packets", 0))),
                closing_packets=(
                    int(r.closing_packets)
                    if getattr(r, "closing_packets", None) is not None
                    and not pd.isna(r.closing_packets)
                    else None
                ),
                stockout_days=int(
                    getattr(
                        r,
                        "stockout_days",
                        5 if getattr(r, "stockout_flag", False) else 0,
                    )
                ),
                stockout_flag=bool(getattr(r, "stockout_flag", False)),
            )
            for r in df.itertuples(index=False)
        ]
    )
    session.flush()
    counts["thr_stock"] = len(df)

    # 8. Child-level operational tables
    df = _read_parquet(village_dir, "measurements.parquet")
    session.add_all(
        [
            Measurement(
                meas_id=str(r.meas_id),
                child_id=str(r.child_id),
                ward_id=_opt_str(getattr(r, "ward_id", None)),
                month_idx=(
                    int(r.month_idx)
                    if getattr(r, "month_idx", None) is not None
                    and not pd.isna(r.month_idx)
                    else None
                ),
                date=_parse_date(getattr(r, "date", r.measured_at)),
                measured_at=_parse_dt(getattr(r, "measured_at", None), asof),
                age_days=int(r.age_days),
                age_months=_opt_float(getattr(r, "age_months", None), 1),
                weight_kg=_opt_float(r.weight_kg, 1),
                len_ht_cm=_opt_float(r.len_ht_cm, 1),
                meas_type=str(r.meas_type).upper(),
                muac_cm=_opt_float(getattr(r, "muac_cm", None), 1),
                oedema=bool(r.oedema),
                z_wfh=_opt_float(getattr(r, "z_wfh", None), 2),
                z_wfa=_opt_float(getattr(r, "z_wfa", None), 2),
                z_hfa=_opt_float(getattr(r, "z_hfa", None), 2),
                z_muac=_opt_float(getattr(r, "z_muac", None), 2),
                l1_class=_opt_str(getattr(r, "l1_class", None)),
                tier=_opt_str(getattr(r, "tier", None)),
                is_scripted=bool(getattr(r, "is_scripted", False)),
                is_practice=bool(getattr(r, "is_practice", False)),
                **_sync_fields(
                    seed,
                    "measurements",
                    str(r.meas_id),
                    _parse_dt(getattr(r, "measured_at", None), asof),
                ),
            )
            for r in df.itertuples(index=False)
        ]
    )
    counts["measurements"] = len(df)

    df = _read_parquet(village_dir, "attendance.parquet")
    session.add_all(
        [
            Attendance(
                child_id=str(r.child_id),
                date=_parse_date(r.date),
                attendance_id=_opt_str(getattr(r, "attendance_id", None)),
                ward_id=_opt_str(getattr(r, "ward_id", None)),
                centre_day_id=_opt_str(getattr(r, "centre_day_id", None)),
                present=bool(r.present),
                hcm_taken=bool(getattr(r, "hcm_taken", getattr(r, "hcm_served", False))),
                lethargic=bool(getattr(r, "lethargic", False)),
                **_sync_fields(
                    seed,
                    "attendance",
                    f"{r.child_id}:{str(r.date)[:10]}",
                    _parse_dt(r.date, asof),
                ),
            )
            for r in df.itertuples(index=False)
        ]
    )
    counts["attendance"] = len(df)

    df = _read_parquet(village_dir, "thr.parquet")
    session.add_all(
        [
            Thr(
                child_id=str(r.child_id),
                period=str(getattr(r, "period", str(r.distribution_date)[:7])),
                thr_id=_opt_str(getattr(r, "thr_id", None)),
                ward_id=_opt_str(getattr(r, "ward_id", None)),
                month_idx=(
                    int(r.month_idx)
                    if getattr(r, "month_idx", None) is not None
                    and not pd.isna(r.month_idx)
                    else None
                ),
                entitled=bool(getattr(r, "entitled", True)),
                collected=bool(getattr(r, "collected", getattr(r, "distributed", False))),
                collected_on=(
                    _parse_date(getattr(r, "collected_on", r.distribution_date))
                    if getattr(r, "distributed", True)
                    else None
                ),
                packets_given=(
                    int(r.packets_given)
                    if getattr(r, "packets_given", None) is not None
                    and not pd.isna(r.packets_given)
                    else None
                ),
                miss_reason=_opt_str(getattr(r, "miss_reason", None)),
            )
            for r in df.itertuples(index=False)
        ]
    )
    counts["thr"] = len(df)

    df = _read_parquet(village_dir, "illness.parquet")
    session.add_all(
        [
            Illness(
                ill_id=str(getattr(r, "ill_id", getattr(r, "illness_id", ""))),
                child_id=str(r.child_id),
                ward_id=_opt_str(getattr(r, "ward_id", None)),
                month_idx=(
                    int(r.month_idx)
                    if getattr(r, "month_idx", None) is not None
                    and not pd.isna(r.month_idx)
                    else None
                ),
                start=_parse_date(getattr(r, "start", r.onset_date)),
                end=_parse_date(getattr(r, "end", None)),
                duration_days=(
                    int(r.duration_days)
                    if getattr(r, "duration_days", None) is not None
                    and not pd.isna(r.duration_days)
                    else None
                ),
                type=str(getattr(r, "type", r.illness_type)).upper(),
                severity=str(r.severity).upper(),
                source=_opt_str(getattr(r, "source", "AWW")),
                treated=(
                    bool(r.treated)
                    if getattr(r, "treated", None) is not None
                    and not pd.isna(r.treated)
                    else None
                ),
                **_sync_fields(
                    seed,
                    "illness",
                    str(getattr(r, "ill_id", getattr(r, "illness_id", ""))),
                    _parse_dt(getattr(r, "start", r.onset_date), asof),
                ),
            )
            for r in df.itertuples(index=False)
        ]
    )
    counts["illness"] = len(df)

    df = _read_parquet(village_dir, "immunisation.parquet")
    session.add_all(
        [
            Immunisation(
                child_id=str(r.child_id),
                vaccine=str(getattr(r, "vaccine", r.dose_code)),
                imm_id=_opt_str(getattr(r, "imm_id", None)),
                ward_id=_opt_str(getattr(r, "ward_id", None)),
                dose_name=_opt_str(getattr(r, "dose_name", None)),
                due_age_months=(
                    int(r.due_age_months)
                    if getattr(r, "due_age_months", None) is not None
                    and not pd.isna(r.due_age_months)
                    else None
                ),
                due=_parse_date(getattr(r, "due", r.due_date)),
                given=_parse_date(getattr(r, "given", getattr(r, "given_date", None))),
                status=str(r.status).upper(),
                **_sync_fields(
                    seed,
                    "immunisation",
                    f"{r.child_id}:{getattr(r, 'vaccine', r.dose_code)}",
                    _parse_dt(getattr(r, "given", getattr(r, "due", r.due_date)), asof),
                ),
            )
            for r in df.itertuples(index=False)
        ]
    )
    counts["immunisation"] = len(df)

    df = _read_parquet(village_dir, "visits.parquet")
    session.add_all(
        [
            Visit(
                visit_id=str(r.visit_id),
                child_id=str(r.child_id),
                ward_id=_opt_str(getattr(r, "ward_id", None)),
                user_id=_opt_str(getattr(r, "user_id", None)),
                planned=_parse_date(getattr(r, "planned", r.visit_date)),
                actual=_parse_date(getattr(r, "actual", r.visit_date)),
                type=str(getattr(r, "type", r.visit_type)).upper(),
                lat=_opt_float(getattr(r, "lat", None)),
                lng=_opt_float(getattr(r, "lng", None)),
                dist_m=_opt_float(getattr(r, "dist_m", None)),
                gps_status=_opt_str(getattr(r, "gps_status", None)),
                outcome=_opt_str(getattr(r, "outcome", None)),
                **_sync_fields(
                    seed,
                    "visits",
                    str(r.visit_id),
                    _parse_dt(getattr(r, "actual", r.visit_date), asof),
                ),
            )
            for r in df.itertuples(index=False)
        ]
    )
    counts["visits"] = len(df)

    df = _read_parquet(village_dir, "asha_notes.parquet")
    session.add_all(
        [
            AshaNote(
                note_id=str(r.note_id),
                child_id=str(r.child_id),
                ward_id=_opt_str(getattr(r, "ward_id", None)),
                date=_parse_date(getattr(r, "date", r.created_at)),
                author=str(getattr(r, "author", r.author_user_id)),
                note_type=_opt_str(getattr(r, "note_type", None)),
                text_hi=str(getattr(r, "text_hi", r.note_text_hi)),
                tags=getattr(r, "tags", None) or [str(getattr(r, "note_type", "NOTE"))],
                **_sync_fields(
                    seed,
                    "asha_notes",
                    str(r.note_id),
                    _parse_dt(getattr(r, "created_at", None), asof),
                ),
            )
            for r in df.itertuples(index=False)
        ]
    )
    counts["asha_notes"] = len(df)

    df = _read_parquet(village_dir, "training_progress.parquet")
    session.add_all(
        [
            TrainingProgress(
                user_id=str(r.user_id),
                module=str(getattr(r, "module", r.module_code)),
                attempt=int(getattr(r, "attempt", 1)),
                training_id=_opt_str(getattr(r, "training_id", None)),
                ward_id=_opt_str(getattr(r, "ward_id", None)),
                module_name=_opt_str(getattr(r, "module_name", None)),
                status=_opt_str(getattr(r, "status", None)),
                score=float(getattr(r, "score", getattr(r, "score_pct", 0.0))),
                completed_on=(
                    _parse_dt(getattr(r, "completed_on", getattr(r, "completed_at", None)), asof)
                    if getattr(r, "completed_at", None) is not None
                    and not pd.isna(getattr(r, "completed_at", None))
                    else None
                ),
            )
            for r in df.itertuples(index=False)
        ]
    )
    counts["training_progress"] = len(df)

    ref_status_map = {"OPEN": "GENERATED", "CLOSED": "DISCHARGED"}
    df = _read_parquet(village_dir, "referrals.parquet")
    session.add_all(
        [
            Referral(
                ref_id=str(getattr(r, "ref_id", r.referral_id)),
                child_id=str(r.child_id),
                ward_id=_opt_str(getattr(r, "ward_id", None)),
                facility_id=_opt_str(getattr(r, "facility_id", None)),
                created=_parse_dt(getattr(r, "created", r.referred_at), asof),
                criteria=str(getattr(r, "criteria", r.reason_code)),
                status=ref_status_map.get(str(r.status).upper(), str(r.status).upper()),
                admitted_on=_parse_date(getattr(r, "admitted_on", None)),
                discharged_on=_parse_date(
                    getattr(r, "discharged_on", getattr(r, "closed_at", None))
                ),
                **_sync_fields(
                    seed,
                    "referrals",
                    str(getattr(r, "ref_id", r.referral_id)),
                    _parse_dt(getattr(r, "created", r.referred_at), asof),
                ),
            )
            for r in df.itertuples(index=False)
        ]
    )
    session.flush()
    counts["referrals"] = len(df)

    return counts


def main() -> None:
    parser = argparse.ArgumentParser(description="Load synthetic village Parquet into DB.")
    parser.add_argument("--seed", type=int, required=True)
    parser.add_argument("--asof", type=str, required=True, help="YYYY-MM-DD")
    parser.add_argument("--village-dir", type=Path, default=REPO_ROOT / "data/synth/village")
    parser.add_argument("--reset", action="store_true")
    parser.add_argument("--with-hero-extras", action="store_true")
    args = parser.parse_args()

    asof_date = date.fromisoformat(args.asof)
    village_dir = args.village_dir if args.village_dir.is_absolute() else REPO_ROOT / args.village_dir

    enable_sqlite_fk(engine)
    with SessionLocal() as session:
        counts = load_synth_data(session, village_dir, args.seed, asof_date, reset=args.reset)
        session.commit()
        if engine.dialect.name == "sqlite":
            fk_issues = session.execute(text("PRAGMA foreign_key_check")).fetchall()
            if fk_issues:
                raise RuntimeError(f"Foreign key violations detected: {fk_issues}")

    print("Loaded village tables:", counts)

    if args.with_hero_extras:
        from scripts.load_hero_extras import load_hero_extras

        with SessionLocal() as session:
            hero_counts = load_hero_extras(session, args.seed, asof_date)
            session.commit()
        print("Loaded Ward 3 hero extras:", hero_counts)


if __name__ == "__main__":
    main()
