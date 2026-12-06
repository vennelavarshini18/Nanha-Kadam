"""Tests for F2: VHSND Batch Weighing Mode (session, due list, close, feature flag)."""

from __future__ import annotations

from datetime import date, datetime, timezone
import uuid

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.db.base import Base
import app.models  # noqa: F401
from app.main import app as fastapi_app
from app.models.core import Action, Attendance, Child, Household, Measurement, User, Ward
from app.services.auth import get_db


@pytest.fixture()
def vhsnd_client():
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
                Ward(ward_id="ward_4", village_id="vil_1", ward_no=4, name="Ward 4", is_hero=False, aww_user_id="usr_aww_4"),
                User(user_id="usr_aww_3", role="AWW", ward_id="ward_3", name="AWW 3", training_status="COMPLETED", badge_on=True),
                User(user_id="usr_aww_4", role="AWW", ward_id="ward_4", name="AWW 4", training_status="COMPLETED", badge_on=True),
                Household(household_id="hh_3_1", ward_id="ward_3", wealth_q=2, migrant_flag=False),
                Child(
                    child_id="chd_vh_red",
                    household_id="hh_3_1",
                    ward_id="ward_3",
                    name="Red Child",
                    dob=date(2025, 8, 1),
                    sex="M",
                    lbw=False,
                    is_scripted=False,
                    is_practice=False,
                    client_uuid=str(uuid.uuid4()),
                    updated_at=now_utc,
                    version=1,
                ),
                Child(
                    child_id="chd_vh_due",
                    household_id="hh_3_1",
                    ward_id="ward_3",
                    name="Due Child",
                    dob=date(2025, 8, 1),
                    sex="F",
                    lbw=False,
                    is_scripted=False,
                    is_practice=False,
                    client_uuid=str(uuid.uuid4()),
                    updated_at=now_utc,
                    version=1,
                ),
                Child(
                    child_id="chd_vh_recent",
                    household_id="hh_3_1",
                    ward_id="ward_3",
                    name="Recent Child",
                    dob=date(2025, 8, 1),
                    sex="M",
                    lbw=False,
                    is_scripted=False,
                    is_practice=False,
                    client_uuid=str(uuid.uuid4()),
                    updated_at=now_utc,
                    version=1,
                ),
                Measurement(
                    meas_id="meas_vh_recent",
                    child_id="chd_vh_recent",
                    ward_id="ward_3",
                    date=date(2026, 10, 10),
                    measured_at=now_utc,
                    age_days=435,
                    weight_kg=9.5,
                    len_ht_cm=76.0,
                    meas_type="LENGTH",
                    client_uuid=str(uuid.uuid4()),
                    updated_at=now_utc,
                    version=1,
                ),
                Action(
                    action_id="act_vh_red",
                    child_id="chd_vh_red",
                    created=now_utc,
                    trigger="SAM",
                    tier="RED",
                    action_code="ACT_6_24M_RED_NRC_REFERRAL",
                    due=date(2026, 10, 18),
                    status="OPEN",
                    client_uuid=str(uuid.uuid4()),
                    updated_at=now_utc,
                    version=1,
                ),
            ]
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


def test_vhsnd_session_due_and_close_lifecycle(
    vhsnd_client,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, SessionLocal = vhsnd_client
    aww3_headers = {"Authorization": f"Bearer {_login(client, 'usr_aww_3')}"}
    aww4_headers = {"Authorization": f"Bearer {_login(client, 'usr_aww_4')}"}

    # Feature flag disabled -> 404 feature_disabled
    monkeypatch.setenv("FEATURE_VHSND", "false")
    r_off = client.post("/api/v1/vhsnd/session", headers=aww3_headers, json={})
    assert r_off.status_code == 404
    assert r_off.json()["detail"]["code"] == "feature_disabled"

    monkeypatch.setenv("FEATURE_VHSND", "true")
    sess_uuid = str(uuid.uuid4())
    r_start1 = client.post(
        "/api/v1/vhsnd/session",
        headers=aww3_headers,
        json={"ward_id": "ward_3", "session_date": "2026-10-15", "client_uuid": sess_uuid},
    )
    assert r_start1.status_code == 201, r_start1.text
    session_id = r_start1.json()["session_id"]
    assert r_start1.json()["n_due"] == 2  # red + due (recent excluded)

    # Idempotent on client_uuid
    r_start2 = client.post(
        "/api/v1/vhsnd/session",
        headers=aww3_headers,
        json={"ward_id": "ward_3", "session_date": "2026-10-15", "client_uuid": sess_uuid},
    )
    assert r_start2.json()["session_id"] == session_id

    # Cross-ward RBAC
    assert client.get("/api/v1/vhsnd/due?ward_id=ward_3", headers=aww4_headers).status_code == 403

    # Due list prioritizes RED_OPEN before DUE
    r_due = client.get(f"/api/v1/vhsnd/due?session_id={session_id}&asof=2026-10-15", headers=aww3_headers)
    assert r_due.status_code == 200, r_due.text
    due_cids = [c["child_id"] for c in r_due.json()["children"]]
    assert due_cids == ["chd_vh_red", "chd_vh_due"]

    # Weigh chd_vh_red in this session -> excluded from subsequent due call
    r_meas = client.post(
        "/api/v1/measurements",
        headers=aww3_headers,
        json={
            "meas_id": "meas_vh_1",
            "child_id": "chd_vh_red",
            "date": "2026-10-15",
            "age_days": 440,
            "weight_kg": 8.9,
            "len_ht_cm": 75.5,
            "meas_type": "LENGTH",
            "session_id": session_id,
            "entry_mode": "LIVE",
        },
    )
    assert r_meas.status_code == 201, r_meas.text

    # Mark chd_vh_due absent
    with SessionLocal() as db:
        db.add(
            Attendance(
                child_id="chd_vh_due",
                date=date(2026, 10, 15),
                attendance_id="att_vh_1",
                ward_id="ward_3",
                present=False,
                hcm_taken=False,
                lethargic=False,
                client_uuid=str(uuid.uuid4()),
                updated_at=datetime.now(timezone.utc),
                version=1,
            )
        )
        db.commit()

    r_due2 = client.get(f"/api/v1/vhsnd/due?session_id={session_id}&asof=2026-10-15", headers=aww3_headers)
    assert r_due2.json()["due_count"] == 0

    # Close session
    r_close = client.post(f"/api/v1/vhsnd/session/{session_id}/close", headers=aww3_headers)
    assert r_close.status_code == 200, r_close.text
    closed = r_close.json()
    assert closed["session"]["ended_at"] is not None
    assert closed["session"]["n_measured"] == 1
    assert closed["session"]["n_absent"] == 1
