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


@pytest.mark.parametrize("oedema", [True, False, None])
def test_batch_oedema_observation_survives_sync(vhsnd_client, oedema):
    client, sessions = vhsnd_client
    headers = {"Authorization": f"Bearer {_login(client, 'usr_aww_3')}"}
    asof = "2026-10-15"
    session = client.post("/api/v1/vhsnd/session", headers=headers, json={
        "ward_id": "ward_3", "session_date": asof, "client_uuid": str(uuid.uuid4()),
    })
    assert session.status_code == 201, session.text
    response = client.post("/api/v1/sync/push", headers=headers, json={
        "device_id": "vhsnd-worker",
        "records": [{
            "table": "measurements", "client_uuid": str(uuid.uuid4()), "version": 1,
            "updated_at": f"{asof}T10:00:00Z",
            "payload": {
                "meas_id": "meas_batch_oedema", "child_id": "chd_vh_due", "ward_id": "ward_3",
                "date": asof, "entry_mode": "LIVE", "session_id": session.json()["session_id"],
                "age_days": 440, "weight_kg": 9.0, "len_ht_cm": 75.5, "meas_type": "LENGTH",
                "muac_cm": 13.0, "oedema": oedema,
            },
        }],
    })
    assert response.status_code == 200, response.text
    assert response.json()["accepted"] == 1
    with sessions() as db:
        reading = db.get(Measurement, "meas_batch_oedema")
        assert reading.oedema is oedema
        if oedema:
            assert reading.l1_class == "SAM"
            assert reading.tier == "RED"
    pull = client.get("/api/v1/sync/pull", headers=headers)
    assert pull.status_code == 200, pull.text
    reading = next(row["payload"] for row in pull.json()["records"] if row["payload"].get("meas_id") == "meas_batch_oedema")
    assert reading["oedema"] is oedema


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


def test_weight_check_sync_preserves_originals_and_urgent_action(vhsnd_client):
    client, session_factory = vhsnd_client
    worker = {"Authorization": f"Bearer {_login(client, 'usr_aww_3')}"}
    other = {"Authorization": f"Bearer {_login(client, 'usr_aww_4')}"}
    timestamp = "2026-10-15T09:30:00Z"
    session_id = "ses_weight_test"
    original_ids = [f"meas_weight_check_{i}" for i in range(5)]
    child_ids = ["chd_vh_red", "chd_vh_due", "chd_vh_recent", "chd_check_3", "chd_check_4"]

    with session_factory() as db:
        db.add(User(user_id="usr_sup_01", role="MUKHYA_SEVIKA", name="Supervisor"))
        for child_id in child_ids[3:]:
            db.add(Child(child_id=child_id, ward_id="ward_3", household_id="hh_3_1",
                         dob=date(2025, 8, 1), sex="M", is_practice=False, is_scripted=False, lbw=False))
        db.commit()
    supervisor = {"Authorization": f"Bearer {_login(client, 'usr_sup_01')}"}

    def record(table, payload, version=1, client_uuid=None):
        return {
            "table": table, "payload": payload, "version": version,
            "client_uuid": client_uuid or str(uuid.uuid4()), "updated_at": timestamp,
        }

    def push(headers, records):
        result = client.post("/api/v1/sync/push", headers=headers, json={"device_id": "test", "records": records})
        assert result.status_code == 200, result.text
        return result.json()

    session_record = record("vhsnd_session", {
        "session_id": session_id, "ward_id": "ward_3", "session_date": "2026-10-15",
        "started_at": timestamp, "mode": "LIVE", "scale_label": "AWC-1",
    })
    originals = [
        record("measurements", {
            "meas_id": meas_id, "child_id": child_id, "ward_id": "ward_3",
            "session_id": session_id, "date": "2026-10-15", "measured_at": timestamp,
            "age_days": 440, "weight_kg": 7.4, "len_ht_cm": 76.0, "meas_type": "LENGTH",
            "muac_cm": 11.0 if index == 0 else 13.0,
        })
        for index, (meas_id, child_id) in enumerate(zip(original_ids, child_ids, strict=True))
    ]
    evidence = {
        "session_id": session_id, "ward_id": "ward_3", "eligible_count": 5, "shifted_count": 4,
        "direction": "LOWER", "samples": [
            {"meas_id": meas_id, "expected_kg": 8.0, "original_kg": 7.4, "repeat_kg": None}
            for meas_id in original_ids[:3]
        ],
    }
    opened = record("vhsnd_weight_checks", evidence)
    assert push(worker, [session_record, *originals, opened])["accepted"] == 7
    cursor = client.get("/api/v1/sync/pull", headers=supervisor).json()["server_ts"]
    completion = record("vhsnd_weight_checks", {
        **evidence, "completed_by": "spoofed",
        "samples": [{**sample, "repeat_kg": 7.4 if index == 0 else 8.0}
                    for index, sample in enumerate(evidence["samples"])],
    }, version=2, client_uuid=opened["client_uuid"])

    assert push(other, [completion])["conflicts"] == [opened["client_uuid"]]
    modified_sample = {**completion, "payload": {
        **completion["payload"], "samples": [
            {**completion["payload"]["samples"][0], "original_kg": 8.0},
            *completion["payload"]["samples"][1:],
        ],
    }}
    assert push(worker, [modified_sample])["conflicts"] == [opened["client_uuid"]]
    assert push(worker, [completion])["accepted"] == 1
    assert push(worker, [completion])["accepted"] == 1
    # Completion arrives after the last pull, even though its offline timestamp predates it.
    supervisor_records = client.get(
        "/api/v1/sync/pull", headers=supervisor, params={"since": cursor},
    ).json()["records"]
    assert any(row["table"] == "vhsnd_session" and row["payload"]["session_id"] == session_id
               for row in supervisor_records)
    received = next(row["payload"] for row in supervisor_records if row["table"] == "vhsnd_weight_checks")
    assert received["completed_by"] == "usr_aww_3"
    assert received["samples"][0]["child_id"] == "chd_vh_red"
    assert received["samples"][1]["repeat_kg"] == 8.0
    assert push(worker, [opened])["accepted"] == 1
    assert not any(row["table"] == "vhsnd_weight_checks"
                   for row in client.get("/api/v1/sync/pull", headers=other).json()["records"])
    with session_factory() as db:
        assert db.get(Action, "act_vh_red").status == "OPEN"
        assert [db.get(Measurement, meas_id).weight_kg for meas_id in original_ids] == [7.4] * 5
