from __future__ import annotations

from datetime import date, datetime, timezone
from pathlib import Path
import sys

import pandas as pd
import pytest
from sqlalchemy import create_engine, inspect, select, text
from sqlalchemy.orm import Session, sessionmaker

BACKEND_DIR = Path(__file__).resolve().parents[1]
REPO_ROOT = BACKEND_DIR.parent
VILLAGE_DIR = REPO_ROOT / "data/synth/village"
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.db.base import Base  # noqa: E402
import app.models  # noqa: F401, E402
from app.models import (  # noqa: E402
    Action,
    Alert,
    AshaNote,
    Attendance,
    CentreDay,
    Child,
    CounsellingPlay,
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
    User,
    Village,
    Visit,
    VoiceLog,
    Ward,
    WardMetricsWeekly,
    WorkerImpactMonthly,
)
from scripts.compute_derived import compute_derived, get_slide7_metrics  # noqa: E402
from scripts.load_hero_extras import load_hero_extras  # noqa: E402
from scripts.load_synth import enable_sqlite_fk, load_synth_data  # noqa: E402

SEED = 42
ASOF = date(2026, 12, 5)


@pytest.fixture(scope="module")
def seeded_db(tmp_path_factory):
    db_path = tmp_path_factory.mktemp("db") / "test_seed.db"
    test_engine = create_engine(
        f"sqlite:///{db_path}", connect_args={"check_same_thread": False}
    )
    enable_sqlite_fk(test_engine)
    Base.metadata.create_all(test_engine)
    TestSession = sessionmaker(bind=test_engine, autoflush=False, autocommit=False)

    with TestSession() as session:
        load_synth_data(session, VILLAGE_DIR, SEED, ASOF, reset=True)
        load_hero_extras(session, SEED, ASOF)
        session.commit()

    yield test_engine, TestSession
    test_engine.dispose()


def test_referential_integrity(seeded_db) -> None:
    test_engine, _ = seeded_db
    with test_engine.connect() as conn:
        violations = conn.execute(text("PRAGMA foreign_key_check")).fetchall()
    assert violations == []


def test_exact_load_parity(seeded_db) -> None:
    _, TestSession = seeded_db
    table_models = {
        "village": Village,
        "ward": Ward,
        "users": User,
        "households": Household,
        "children": Child,
        "measurements": Measurement,
        "attendance": Attendance,
        "thr": Thr,
        "thr_stock": ThrStock,
        "illness": Illness,
        "immunisation": Immunisation,
        "visits": Visit,
    }
    with TestSession() as session:
        for name, model in table_models.items():
            parquet_count = len(pd.read_parquet(VILLAGE_DIR / f"{name}.parquet"))
            db_count = len(session.execute(select(model)).scalars().all())
            assert db_count == parquet_count, f"Mismatch for {name}: {db_count} != {parquet_count}"


def test_no_hidden_truth_leakage(seeded_db) -> None:
    test_engine, _ = seeded_db
    insp = inspect(test_engine)
    table_names = insp.get_table_names()
    assert "truth" not in table_names

    forbidden_cols = {"archetype", "true_wfh_z", "true_weight"}
    for tname in table_names:
        cols = {c["name"] for c in insp.get_columns(tname)}
        assert not (cols & forbidden_cols), f"Hidden truth columns in {tname}: {cols & forbidden_cols}"


def test_hero_ward_isolation(seeded_db) -> None:
    _, TestSession = seeded_db
    with TestSession() as session:
        hero_ward = session.execute(select(Ward).where(Ward.is_hero.is_(True))).scalar_one()
        hero_ward_id = hero_ward.ward_id
        non_hero_ward_ids = {
            w.ward_id
            for w in session.execute(select(Ward).where(Ward.is_hero.is_(False))).scalars()
        }
        assert len(non_hero_ward_ids) == 4

        hero_child_ids = {
            c.child_id
            for c in session.execute(select(Child).where(Child.ward_id == hero_ward_id)).scalars()
        }
        non_hero_child_ids = {
            c.child_id
            for c in session.execute(select(Child).where(Child.ward_id.in_(non_hero_ward_ids))).scalars()
        }

        # voice_log
        voice_rows = session.execute(select(VoiceLog)).scalars().all()
        assert len(voice_rows) > 0
        hero_user_ids = {
            u.user_id
            for u in session.execute(select(User).where(User.ward_id == hero_ward_id)).scalars()
        }
        assert all(v.user_id in hero_user_ids for v in voice_rows)

        # measurement_audit
        audits = session.execute(select(MeasurementAudit)).scalars().all()
        assert len(audits) > 0
        meas_ward = {
            m.meas_id: m.ward_id
            for m in session.execute(select(Measurement)).scalars()
        }
        assert all(meas_ward[a.meas_id] == hero_ward_id for a in audits)

        # gps_pings
        pings = session.execute(select(GpsPing)).scalars().all()
        assert len(pings) > 0
        visit_ward = {
            v.visit_id: v.ward_id
            for v in session.execute(select(Visit)).scalars()
        }
        assert all(visit_ward[p.visit_id] == hero_ward_id for p in pings)

        # referral_events & shares
        ref_events = session.execute(select(ReferralEvent)).scalars().all()
        shares = session.execute(select(Share)).scalars().all()
        assert len(ref_events) > 0
        assert len(shares) > 0
        ref_child = {
            r.ref_id: r.child_id
            for r in session.execute(select(Referral)).scalars()
        }
        assert all(ref_child[e.ref_id] in hero_child_ids for e in ref_events)
        assert all(ref_child[s.ref_id] in hero_child_ids for s in shares)

        # counselling_plays
        plays = session.execute(select(CounsellingPlay)).scalars().all()
        assert len(plays) > 0
        assert all(p.child_id in hero_child_ids for p in plays)
        assert not any(p.child_id in non_hero_child_ids for p in plays)

        # thr_movement
        moves = session.execute(select(ThrMovement)).scalars().all()
        assert len(moves) > 0
        assert all(m.ward_id == hero_ward_id for m in moves)


def test_sync_and_schema_compliance(seeded_db) -> None:
    _, TestSession = seeded_db
    sync_models = [
        Child,
        Measurement,
        Attendance,
        Illness,
        Immunisation,
        Visit,
        AshaNote,
        Referral,
    ]
    with TestSession() as session:
        meta = session.get(SchemaMeta, "schema_version")
        assert meta is not None
        assert meta.value == "0.1.0"

        for model in sync_models:
            rows = session.execute(select(model)).scalars().all()
            assert len(rows) > 0
            for r in rows:
                assert r.client_uuid and len(r.client_uuid) == 36
                assert r.updated_at is not None
                assert r.version >= 1
                assert r.deleted_at is None


def test_derived_pipeline_and_exclusions(seeded_db) -> None:
    _, TestSession = seeded_db
    with TestSession() as session:
        hero_child = session.execute(
            select(Child).where(
                Child.ward_id == "ward_3",
                Child.is_scripted.is_(False),
                Child.is_practice.is_(False),
            )
        ).scalars().first()
        other_child = session.execute(
            select(Child).where(
                Child.ward_id == "ward_1",
                Child.is_scripted.is_(False),
                Child.is_practice.is_(False),
            )
        ).scalars().first()
        scripted_child = session.execute(
            select(Child).where(Child.is_scripted.is_(True))
        ).scalars().first()

        assert hero_child is not None
        assert other_child is not None

        # Insert minimal risk + risk_reasons fixture
        session.add_all(
            [
                Risk(
                    child_id=hero_child.child_id,
                    asof=ASOF,
                    l1_class="MAM",
                    l2_flags=["FLATLINE", "SILENT_DROPOFF"],
                    p30=0.45,
                    p60=0.62,
                    tier="RED",
                    action_code="ACT_HOME_VISIT_URGENT",
                ),
                Risk(
                    child_id=other_child.child_id,
                    asof=ASOF,
                    l1_class="NORMAL",
                    l2_flags=["MISSED_VACCINE"],
                    p30=0.22,
                    p60=0.35,
                    tier="YELLOW",
                    action_code="ACT_VACCINE_REMIND",
                ),
                RiskReason(
                    reason_id=f"rsn_{hero_child.child_id}",
                    child_id=hero_child.child_id,
                    asof=ASOF,
                    feature="weight_delta_60d",
                    contribution=0.31,
                    reason_code="RSN_FLATLINE",
                ),
            ]
        )
        if scripted_child is not None:
            session.add(
                Risk(
                    child_id=scripted_child.child_id,
                    asof=ASOF,
                    l1_class="SAM",
                    l2_flags=["FLATLINE"],
                    p30=0.90,
                    p60=0.95,
                    tier="RED",
                    action_code="ACT_NRC_REFER",
                )
            )
        session.flush()

        derived_counts = compute_derived(session, ASOF)
        session.commit()

        assert derived_counts["risk_snapshot_weekly"] >= 1
        assert derived_counts["alerts"] >= 3
        assert derived_counts["actions"] >= 2
        assert derived_counts["ward_metrics_weekly"] == 5
        assert derived_counts["worker_impact_monthly"] == 5

        summary = get_slide7_metrics(session, ASOF)
        # Scripted child must be excluded from analytical totals (200 non-scripted)
        assert summary["total_analytical_children"] == 200
        assert summary["total_flagged_drift"] == 2
        assert summary["alerts_generated"] == derived_counts["alerts"]
        assert summary["actions_open"] == derived_counts["actions"]


def test_idempotency(seeded_db) -> None:
    _, TestSession = seeded_db
    with TestSession() as session:
        first_counts = load_synth_data(session, VILLAGE_DIR, SEED, ASOF, reset=True)
        first_hero = load_hero_extras(session, SEED, ASOF)
        session.commit()

        second_counts = load_synth_data(session, VILLAGE_DIR, SEED, ASOF, reset=True)
        second_hero = load_hero_extras(session, SEED, ASOF)
        session.commit()

    assert first_counts == second_counts
    assert first_hero == second_hero
