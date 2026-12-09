"""Tests for F8: Non-punitive Worker Readiness Tracker."""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta, timezone
from threading import Barrier
import uuid

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.pool import StaticPool

from app.db.base import Base
import app.models  # noqa: F401
from app.main import app as fastapi_app
from app.models.core import Action, Child, Household, Measurement, MeasurementAudit, User, Ward
from app.models.derived import ReadinessStatus
from app.services.auth import get_db
from app.services.readiness import compute_worker_readiness, evaluate_and_persist_readiness


def test_compute_worker_readiness_all_states_and_edge_cases() -> None:
    # 1. IN_TRAINING when abhyas not completed
    st1, r1 = compute_worker_readiness(abhyas_completed=False, modules_completed=0)
    assert st1 == "IN_TRAINING"
    assert len(r1) == 1

    # 2. FIELD_READY when abhyas completed and no support triggers
    st2, r2 = compute_worker_readiness(
        abhyas_completed=True,
        modules_completed=3,
        dq_flag_rate=0.05,
        total_measurements=25,
        days_since_active=2,
        open_actions_over_7d=1,
    )
    assert st2 == "FIELD_READY"
    assert r2 == []

    # 3. NEEDS_SUPPORT when DQ flag rate exceeds threshold with sufficient n
    st3, r3 = compute_worker_readiness(
        abhyas_completed=True,
        modules_completed=3,
        dq_flag_rate=0.25,
        total_measurements=25,
        days_since_active=1,
        open_actions_over_7d=0,
    )
    assert st3 == "NEEDS_SUPPORT"
    assert any("माप-जांच" in s for s in r3)

    # 4. Small sample guard (< 20 measurements): high DQ rate does NOT trigger NEEDS_SUPPORT
    st4, _ = compute_worker_readiness(
        abhyas_completed=True,
        modules_completed=3,
        dq_flag_rate=0.50,
        total_measurements=5,
        days_since_active=1,
        open_actions_over_7d=0,
    )
    assert st4 == "FIELD_READY"

    # 5. Inactivity and overdue open actions trigger NEEDS_SUPPORT
    st5, r5 = compute_worker_readiness(
        abhyas_completed=True,
        modules_completed=3,
        dq_flag_rate=0.0,
        total_measurements=0,
        days_since_active=20,
        open_actions_over_7d=3,
    )
    assert st5 == "NEEDS_SUPPORT"
    assert len(r5) == 2


@pytest.fixture()
def readiness_client():
    engine = create_engine(
        "sqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    TestingSessionLocal = sessionmaker(bind=engine, autoflush=False, autocommit=False)
    Base.metadata.create_all(bind=engine)

    now_utc = datetime(2026, 10, 15, 9, 0, tzinfo=timezone.utc)
    with TestingSessionLocal() as db:
        db.add_all(
            [
                Ward(ward_id="ward_3", village_id="vil_1", ward_no=3, name="Ward 3", is_hero=True, aww_user_id="usr_aww_3"),
                Ward(ward_id="ward_5", village_id="vil_1", ward_no=5, name="Ward 5", is_hero=False, aww_user_id="usr_aww_5"),
                User(user_id="usr_aww_3", role="AWW", ward_id="ward_3", name="Sunita", training_status="COMPLETED", badge_on=True, abhyas_completed=True),
                User(user_id="usr_aww_5", role="AWW", ward_id="ward_5", name="Rekha", training_status="COMPLETED", badge_on=True, abhyas_completed=True),
                User(user_id="usr_sup_01", role="MUKHYA_SEVIKA", ward_id=None, name="Mukhya Sevika", training_status="COMPLETED", badge_on=True),
                Household(household_id="hh_5_1", ward_id="ward_5", wealth_q=2, migrant_flag=False),
                Child(
                    child_id="chd_r_5",
                    household_id="hh_5_1",
                    ward_id="ward_5",
                    name="Child 5",
                    dob=date(2025, 1, 1),
                    sex="M",
                    lbw=False,
                    is_scripted=False,
                    is_practice=False,
                    client_uuid=str(uuid.uuid4()),
                    updated_at=now_utc,
                    version=1,
                ),
            ]
        )
        # 20 measurements for usr_aww_5 with 5 DQ warnings -> 25% > 10% -> NEEDS_SUPPORT
        for idx in range(20):
            mid = f"meas_r5_{idx}"
            db.add(
                Measurement(
                    meas_id=mid,
                    child_id="chd_r_5",
                    ward_id="ward_5",
                    date=date(2026, 10, 15),
                    measured_at=now_utc,
                    age_days=650,
                    weight_kg=9.0,
                    len_ht_cm=75.0,
                    meas_type="LENGTH",
                    client_uuid=str(uuid.uuid4()),
                    updated_at=now_utc,
                    version=1,
                )
            )
            db.add(
                MeasurementAudit(
                    meas_id=mid,
                    entered_by="usr_aww_5",
                    entered_at=now_utc - timedelta(minutes=idx),
                    entry_method="TYPED",
                    guardian_msg="TERMINAL_DIGIT_HEAPING" if idx < 5 else None,
                    accepted=True,
                )
            )
        db.commit()

    def override_get_db():
        db = TestingSessionLocal()
        try:
            yield db
        finally:
            db.close()

    fastapi_app.dependency_overrides[get_db] = override_get_db
    with TestClient(fastapi_app) as client:
        yield client, TestingSessionLocal
    fastapi_app.dependency_overrides.clear()


def _login(client: TestClient, user_id: str) -> str:
    resp = client.post("/api/v1/auth/login", json={"user_id": user_id, "pin": "1234"})
    assert resp.status_code == 200, resp.text
    return resp.json()["access_token"]


def test_readiness_endpoints_non_punitive_and_persisted(
    readiness_client,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, SessionLocal = readiness_client
    aww3_headers = {"Authorization": f"Bearer {_login(client, 'usr_aww_3')}"}
    sup_headers = {"Authorization": f"Bearer {_login(client, 'usr_sup_01')}"}

    # Feature flag disabled -> 404
    monkeypatch.setenv("FEATURE_READINESS", "false")
    r_off = client.get("/api/v1/readiness/me", headers=aww3_headers)
    assert r_off.status_code == 404
    assert r_off.json()["detail"]["code"] == "feature_disabled"

    monkeypatch.setenv("FEATURE_READINESS", "true")
    r_me = client.get("/api/v1/readiness/me?asof=2026-10-15", headers=aww3_headers)
    assert r_me.status_code == 200, r_me.text
    me_body = r_me.json()
    assert me_body["readiness_status"] == "FIELD_READY"
    assert "आप तैयार हैं" in me_body["encouragement_hi"]
    assert "score" not in r_me.text and "rank" not in r_me.text

    r_sup = client.get("/api/v1/supervisor/readiness?asof=2026-10-15", headers=sup_headers)
    assert r_sup.status_code == 200, r_sup.text
    sup_body = r_sup.json()
    assert "score" not in r_sup.text and "rank" not in r_sup.text
    aww_map = {a["user_id"]: a for a in sup_body["awws"]}
    assert aww_map["usr_aww_3"]["readiness_status"] == "FIELD_READY"
    assert aww_map["usr_aww_5"]["readiness_status"] == "NEEDS_SUPPORT"
    assert len(aww_map["usr_aww_5"]["coaching_suggestions"]) >= 1

    with SessionLocal() as db:
        persisted = db.get(ReadinessStatus, ("usr_aww_5", date(2026, 10, 15)))
        assert persisted is not None
        assert persisted.status == "NEEDS_SUPPORT"


def test_overlapping_first_readiness_requests_save_one_row(tmp_path) -> None:
    engine = create_engine(f"sqlite:///{tmp_path / 'readiness.db'}")
    Base.metadata.create_all(bind=engine)
    first_reads = Barrier(2, timeout=5)

    class OverlappingSession(Session):
        def get(self, entity, ident, **kwargs):
            row = super().get(entity, ident, **kwargs)
            if entity is ReadinessStatus and row is None:
                # With a separate read and insert, both sessions would observe no row.
                first_reads.wait()
            return row

    worker_id = "usr_aww_readiness"
    asof = date(2026, 10, 15)
    with Session(engine) as db:
        db.add(User(user_id=worker_id, role="AWW", name="Worker", training_status="IN_PROGRESS"))
        db.commit()

    def evaluate() -> str:
        with OverlappingSession(engine) as db:
            status, *_ = evaluate_and_persist_readiness(db, db.get(User, worker_id), asof)
            db.commit()
            return status

    with ThreadPoolExecutor(max_workers=2) as pool:
        requests = [pool.submit(evaluate) for _ in range(2)]
        assert [request.result() for request in requests] == ["IN_TRAINING", "IN_TRAINING"]

    with Session(engine) as db:
        assert db.query(ReadinessStatus).count() == 1
        assert db.get(ReadinessStatus, (worker_id, asof)).status == "IN_TRAINING"
    engine.dispose()
