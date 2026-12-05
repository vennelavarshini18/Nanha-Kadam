"""Tests for Task 8 & Task 9: L0 audit, ward queue, NRC referral slip, and demo reset."""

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
from app.models.core import Action, Child, Facility, Household, Measurement, MeasurementAudit, User, Ward
from app.services.auth import get_db
from app.services.seed_db import seed_database_from_village


@pytest.fixture()
def unit_client():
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
                User(user_id="usr_sup_01", role="MUKHYA_SEVIKA", ward_id=None, name="Mukhya Sevika", training_status="COMPLETED", badge_on=True),
                Facility(facility_id="fac_nrc_1", type="NRC", name="District NRC", name_hi="जिला पोषण पुनर्वास केंद्र", village_id="vil_1"),
                Household(household_id="hh_3_1", ward_id="ward_3", wealth_q=2, migrant_flag=False),
            ]
        )
        for idx in range(1, 5):
            db.add(
                Child(
                    child_id=f"chd_e2e_{idx}",
                    household_id="hh_3_1",
                    ward_id="ward_3",
                    name=f"Child {idx}",
                    name_hi=f"बच्चा {idx}",
                    dob=date(2025, 1, 1),
                    sex="M",
                    lbw=False,
                    is_scripted=False,
                    is_practice=False,
                    client_uuid=str(uuid.uuid4()),
                    updated_at=now_utc,
                    version=1,
                )
            )
        # Baseline measurement for chd_e2e_1 at 68.0 cm
        db.add(
            Measurement(
                meas_id="meas_base_1",
                child_id="chd_e2e_1",
                ward_id="ward_3",
                date=date(2026, 9, 15),
                measured_at=datetime(2026, 9, 15, 9, 0, tzinfo=timezone.utc),
                age_days=620,
                weight_kg=8.5,
                len_ht_cm=68.0,
                meas_type="LENGTH",
                muac_cm=13.0,
                oedema=False,
                client_uuid=str(uuid.uuid4()),
                updated_at=now_utc,
                version=1,
            )
        )
        # 4 open actions in ward_3 (2 YELLOW, 2 RED, 1 overdue) to test top-3 prioritization
        db.add_all(
            [
                Action(
                    action_id="act_q_y1",
                    child_id="chd_e2e_1",
                    created=now_utc,
                    trigger="MAM",
                    tier="YELLOW",
                    action_code="ACT_YELLOW_1",
                    due=date(2026, 10, 18),
                    status="OPEN",
                    client_uuid=str(uuid.uuid4()),
                    updated_at=now_utc,
                    version=1,
                ),
                Action(
                    action_id="act_q_r1",
                    child_id="chd_e2e_2",
                    created=now_utc,
                    trigger="SAM",
                    tier="RED",
                    action_code="ACT_RED_1",
                    due=date(2026, 10, 12),
                    status="OPEN",
                    client_uuid=str(uuid.uuid4()),
                    updated_at=now_utc,
                    version=1,
                ),
                Action(
                    action_id="act_q_r2",
                    child_id="chd_e2e_3",
                    created=now_utc,
                    trigger="SAM",
                    tier="RED",
                    action_code="ACT_RED_2",
                    due=date(2026, 10, 16),
                    status="OPEN",
                    client_uuid=str(uuid.uuid4()),
                    updated_at=now_utc,
                    version=1,
                ),
                Action(
                    action_id="act_q_y2",
                    child_id="chd_e2e_4",
                    created=now_utc,
                    trigger="FLATLINE",
                    tier="YELLOW",
                    action_code="ACT_YELLOW_2",
                    due=date(2026, 10, 20),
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


def test_l0_plausibility_and_measurement_audit(unit_client) -> None:
    client, SessionLocal = unit_client
    headers = {"Authorization": f"Bearer {_login(client, 'usr_aww_3')}"}

    # Shrinking height 68 -> 62 cm triggers 422 confirmation prompt
    r_soft = client.post(
        "/api/v1/measurements",
        headers=headers,
        json={
            "meas_id": "meas_shrink_1",
            "child_id": "chd_e2e_1",
            "date": "2026-10-15",
            "age_days": 650,
            "weight_kg": 8.7,
            "len_ht_cm": 62.0,
            "meas_type": "LENGTH",
            "entry_method": "VOICE",
            "edited_from": "68.0",
            "confirm_override": False,
        },
    )
    assert r_soft.status_code == 422
    detail = r_soft.json()["detail"]
    assert detail["requires_confirmation"] is True
    assert "SHRINKING_HEIGHT" in detail["flags"]

    # Confirm override -> 201 and MeasurementAudit row written
    r_ok = client.post(
        "/api/v1/measurements",
        headers=headers,
        json={
            "meas_id": "meas_shrink_1",
            "child_id": "chd_e2e_1",
            "date": "2026-10-15",
            "age_days": 650,
            "weight_kg": 8.7,
            "len_ht_cm": 62.0,
            "meas_type": "LENGTH",
            "entry_method": "VOICE",
            "edited_from": "68.0",
            "confirm_override": True,
        },
    )
    assert r_ok.status_code == 201, r_ok.text
    assert "SHRINKING_HEIGHT" in r_ok.json()["dq_flags"]

    with SessionLocal() as db:
        audit = db.get(MeasurementAudit, "meas_shrink_1")
        assert audit is not None
        assert audit.entry_method == "VOICE"
        assert audit.edited_from == "68.0"
        assert audit.accepted is True
        assert audit.guardian_msg is not None


def test_ward_queue_prioritizes_red_then_yellow_top_3(unit_client) -> None:
    client, _ = unit_client
    aww3_headers = {"Authorization": f"Bearer {_login(client, 'usr_aww_3')}"}
    aww4_headers = {"Authorization": f"Bearer {_login(client, 'usr_aww_4')}"}

    assert client.get("/api/v1/ward/ward_3/queue", headers=aww4_headers).status_code == 403

    r_q = client.get("/api/v1/ward/ward_3/queue?asof=2026-10-15", headers=aww3_headers)
    assert r_q.status_code == 200, r_q.text
    q = r_q.json()
    assert len(q["top_actions"]) == 3
    assert [a["action_id"] for a in q["top_actions"]] == ["act_q_r1", "act_q_r2", "act_q_y1"]
    assert [a["action_id"] for a in q["overdue_followups"]] == ["act_q_r1"]
    assert len(q["scheduled_weighings"]) == 4


def test_referral_lifecycle_and_hindi_slip(unit_client) -> None:
    client, _ = unit_client
    headers = {"Authorization": f"Bearer {_login(client, 'usr_aww_3')}"}

    r_create = client.post(
        "/api/v1/referral",
        headers=headers,
        json={
            "child_id": "chd_e2e_2",
            "facility_id": "fac_nrc_1",
            "criteria": "SAM with oedema",
            "status": "GENERATED",
        },
    )
    assert r_create.status_code == 201, r_create.text
    ref_id = r_create.json()["ref_id"]

    r_sent = client.patch(
        f"/api/v1/referral/{ref_id}/status",
        headers=headers,
        json={"status": "SENT"},
    )
    assert r_sent.status_code == 200
    assert r_sent.json()["status"] == "SENT"

    r_admit = client.patch(
        f"/api/v1/referral/{ref_id}/status",
        headers=headers,
        json={"status": "ADMITTED"},
    )
    assert r_admit.status_code == 200
    assert r_admit.json()["status"] == "ADMITTED"
    assert r_admit.json()["admitted_on"] is not None

    r_slip = client.get(f"/api/v1/referral/{ref_id}/slip", headers=headers)
    assert r_slip.status_code == 200
    assert "text/html" in r_slip.headers["content-type"]
    assert "पोषण पुनर्वास केंद्र (NRC)" in r_slip.text
    assert "SAM with oedema" in r_slip.text


def test_demo_reset_endpoint_and_guard(monkeypatch: pytest.MonkeyPatch) -> None:
    engine = create_engine(
        "sqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    TestingSessionLocal = sessionmaker(bind=engine, autoflush=False, autocommit=False)
    Base.metadata.create_all(bind=engine)

    with TestingSessionLocal() as db:
        seed_database_from_village(db, asof=date(2026, 10, 15))

    def override_get_db():
        db = TestingSessionLocal()
        try:
            yield db
        finally:
            db.close()

    fastapi_app.dependency_overrides[get_db] = override_get_db
    try:
        with TestClient(fastapi_app) as client:
            headers = {"Authorization": f"Bearer {_login(client, 'usr_aww_3')}"}

            # Mutate DB by adding a child
            r_add = client.post(
                "/api/v1/children",
                headers=headers,
                json={
                    "child_id": "chd_temp_demo",
                    "household_id": "hh_3_01",
                    "ward_id": "ward_3",
                    "name": "Temp Child",
                    "dob": "2025-06-01",
                    "sex": "M",
                },
            )
            assert r_add.status_code == 201, r_add.text

            # Guarded when DEMO_MODE=false
            monkeypatch.setenv("DEMO_MODE", "false")
            assert client.post("/api/v1/demo/reset", headers=headers).status_code == 403

            # Reset restores canonical 208 children
            monkeypatch.setenv("DEMO_MODE", "true")
            r_reset = client.post("/api/v1/demo/reset?asof=2026-10-15", headers=headers)
            assert r_reset.status_code == 200, r_reset.text
            body = r_reset.json()
            assert body["status"] == "reset"
            assert body["counts"]["children"] == 208

            with TestingSessionLocal() as db:
                assert db.get(Child, "chd_temp_demo") is None
                assert db.query(Child).count() == 208
    finally:
        fastapi_app.dependency_overrides.clear()
