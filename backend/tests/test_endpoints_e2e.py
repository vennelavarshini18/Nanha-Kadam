"""Tests for Task 8 & Task 9: L0 audit, ward queue, NRC referral slip, and demo reset."""

from __future__ import annotations

from datetime import date, datetime, timedelta, timezone
import json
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
from app.models.hero import ReferralEvent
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


def test_correct_past_measurement_preserves_date_and_audit(unit_client, monkeypatch) -> None:
    from app.models.core import Risk
    from app.services.risk_engine import evaluate_child_risk

    client, sessions = unit_client
    monkeypatch.setenv("FEATURE_VACCINES", "false")
    headers = {"Authorization": f"Bearer {_login(client, 'usr_aww_3')}"}
    other_ward = {"Authorization": f"Bearer {_login(client, 'usr_aww_4')}"}
    with sessions() as db:
        original = db.get(Measurement, "meas_base_1")
        key = original.client_uuid
        db.add(Measurement(
            meas_id="meas_later", child_id=original.child_id, ward_id=original.ward_id,
            date=date(2026, 10, 15), measured_at=datetime(2026, 10, 15, 8, tzinfo=timezone.utc),
            age_days=651, weight_kg=9.1, len_ht_cm=75, meas_type="LENGTH", l1_class="NORMAL", z_wfh=0.1,
        ))
        db.flush()
        evaluate_child_risk(db, original.child_id, date(2026, 10, 15), persist=True)
        action = db.get(Action, "act_q_y1")
        action.status, action.resolved_at = "OPEN", None
        db.commit()
    cursor = client.get("/api/v1/sync/pull", headers=headers).json()["server_ts"]
    correction = {
        "table": "measurements", "client_uuid": key, "version": 2,
        "updated_at": "2026-12-07T15:00:00Z",
        "payload": {
            "meas_id": "meas_base_1", "child_id": "chd_e2e_1", "ward_id": "ward_3",
            "correction_base_version": 1, "len_ht_cm": 72.5, "entry_method": "TYPED",
            # Identity and timing cannot be changed through a correction.
            "date": "2026-12-07", "measured_at": "2026-12-07T15:00:00Z", "age_days": 1000,
        },
    }
    def push(record, auth=headers):
        return client.post("/api/v1/sync/push", headers=auth, json={"device_id": "test", "records": [record]})

    denied = push(correction, other_ward).json()
    assert denied["rejected_indices"] == [0] and denied["rejected_measurements"] == []
    assert push(correction).json()["accepted"] == 1
    assert push(correction).json()["accepted"] == 1  # Replay after a lost response.
    stale = push({**correction, "updated_at": "2026-12-07T15:01:00Z"}).json()
    assert stale["rejected_indices"] == [0]
    assert stale["rejected_measurements"][0]["payload"]["len_ht_cm"] == 72.5
    with sessions() as db:
        saved = db.get(Measurement, "meas_base_1")
        assert (saved.client_uuid, saved.version, saved.date, saved.age_days) == (key, 2, date(2026, 9, 15), 620)
        assert saved.measured_at.date() == date(2026, 9, 15)
        assert saved.len_ht_cm == 72.5 and saved.z_wfh is not None
        assert db.get(Measurement, "meas_later").len_ht_cm == 75
        assert db.query(Measurement).filter_by(child_id=saved.child_id).count() == 2
        audit = db.get(MeasurementAudit, saved.meas_id)
        assert len(json.loads(audit.edited_from)["corrections"]) == 1
        assert json.loads(audit.edited_from)["corrections"][0]["previous_reading"]["len_ht_cm"] == 68
        assert db.get(Risk, (saved.child_id, date(2026, 9, 15))) is not None
        assert db.get(Risk, (saved.child_id, date(2026, 10, 15))) is not None
        assert db.get(Action, "act_q_y1").status == "OPEN"
    pull = client.get("/api/v1/sync/pull", headers=headers, params={"since": cursor}).json()
    updated = [row for row in pull["records"] if row["table"] == "measurements" and row["client_uuid"] == key]
    assert len(updated) == 1 and updated[0]["payload"]["len_ht_cm"] == 72.5


def test_delete_measurement_sync_keeps_tombstone_and_audit(unit_client, monkeypatch) -> None:
    from app.models.core import Risk

    client, sessions = unit_client
    monkeypatch.setenv("FEATURE_VACCINES", "false")
    worker = {"Authorization": f"Bearer {_login(client, 'usr_aww_3')}"}
    other = {"Authorization": f"Bearer {_login(client, 'usr_aww_4')}"}
    with sessions() as db:
        key = db.get(Measurement, "meas_base_1").client_uuid
    cursor = client.get("/api/v1/sync/pull", headers=worker).json()["server_ts"]
    now = datetime.now(timezone.utc).isoformat()
    record = {
        "table": "measurements", "client_uuid": key, "version": 2, "updated_at": now, "deleted_at": now,
        "payload": {"meas_id": "meas_base_1", "child_id": "chd_e2e_1", "ward_id": "ward_3",
                    "deletion_base_version": 1, "weight_kg": 30},
    }
    def push(item, headers=worker):
        result = client.post("/api/v1/sync/push", headers=headers, json={"device_id": "test", "records": [item]})
        assert result.status_code == 200, result.text
        return result.json()

    denied = push(record, other)
    assert denied["rejection_reasons"] == {"0": "WARD_ACCESS"} and not denied["rejected_measurements"]
    stale = push({**record, "version": 3, "payload": {**record["payload"], "deletion_base_version": 2}})
    assert stale["rejection_reasons"] == {"0": "STALE_VERSION"}
    assert stale["rejected_measurements"][0]["deleted_at"] is None
    assert push(record)["accepted"] == 1
    assert push(record)["accepted"] == 1
    undo_by_stale_edit = {**record, "deleted_at": None, "version": 3,
                          "payload": {"meas_id": "meas_base_1", "child_id": "chd_e2e_1"}}
    assert push(undo_by_stale_edit)["rejection_reasons"] == {"0": "RECORD_CHANGED"}
    pulled = client.get("/api/v1/sync/pull", params={"since": cursor}, headers=worker).json()["records"]
    assert any(row["table"] == "measurements" and row["client_uuid"] == key and row["deleted_at"] for row in pulled)
    with sessions() as db:
        row = db.get(Measurement, "meas_base_1")
        assert row.deleted_at is not None and row.weight_kg == 8.5 and row.version == 2
        audit = json.loads(db.get(MeasurementAudit, row.meas_id).edited_from)["corrections"]
        assert len(audit) == 1 and audit[0]["operation"] == "DELETE"
        assert db.get(Risk, (row.child_id, row.date)).l1_class == "NORMAL"
        assert db.get(Action, "act_q_y1").status == "OPEN"


def _registration_payload():
    from app.services.registration import IST

    now = datetime.now(IST)
    return {
        "registration_id": str(uuid.uuid4()), "ward_id": "ward_3",
        "household": {"lat": 25.3, "lon": 82.9, "geo_accuracy_m": 18, "water_src": "PIPED"},
        "child": {
            "name": "Registration Test", "name_hi": "परीक्षण", "gender": "F",
            "dob": (now.date() - timedelta(days=400)).isoformat(), "birth_weight_kg": 2.7,
            "mother_name": "Caregiver", "caregiver_phone": "0000000000", "mcp_card_verified": True,
        },
        "measurement": {
            "measured_at": now.isoformat(), "weight_kg": 7.2, "length_or_height_cm": 73.2,
            "measurement_type": "RECUMBENT", "muac_cm": 11.2, "oedema": False,
        },
        "completed_vaccines": ["BCG"], "recent_illness_14d": ["FEVER"],
    }


def test_registration_is_atomic_ward_scoped_and_scored(unit_client) -> None:
    from app.models.core import Alert, Illness, Immunisation, RiskReason, Visit

    client, sessions = unit_client
    worker = {"Authorization": f"Bearer {_login(client, 'usr_aww_3')}"}
    other_ward = {"Authorization": f"Bearer {_login(client, 'usr_aww_4')}"}
    supervisor = {"Authorization": f"Bearer {_login(client, 'usr_sup_01')}"}
    payload = _registration_payload()
    assert client.post("/api/v1/children/onboard", json=payload, headers=other_ward).status_code == 403

    bad = _registration_payload()
    bad["measurement"]["weight_kg"] = 30  # Passes generic bounds, fails the under-24-month L0 check.
    blocked = client.post("/api/v1/children/onboard", json=bad, headers=worker)
    assert blocked.status_code == 422, blocked.text
    with sessions() as db:
        assert db.get(Household, f"hh_{bad['registration_id']}") is None
        assert db.get(Child, f"chd_{bad['registration_id']}") is None

    response = client.post("/api/v1/children/onboard", json=payload, headers=worker)
    assert response.status_code == 201, response.text
    result = response.json()
    child_id = result["child"]["child_id"]
    assert result["household"]["lng"] == 82.9
    assert result["measurement"]["z_wfh"] is not None
    assert result["risk"]["tier"] == result["action"]["tier"] == "RED"
    with sessions() as db:
        assert db.get(Visit, f"vis_{payload['registration_id']}").gps_status == "VERIFIED"
        assert db.get(Immunisation, (child_id, "BCG")).status == "GIVEN"
        assert db.query(Illness).filter_by(child_id=child_id, type="FEVER").count() == 1
        assert db.query(RiskReason).filter_by(child_id=child_id).count() > 0
        assert db.query(Alert).filter_by(child_id=child_id).count() == 1
    children = client.get("/api/v1/children", headers=worker).json()
    assert any(row["child_id"] == child_id for row in children)
    queue = client.get("/api/v1/queue", headers=worker).json()
    assert any(row["child_id"] == child_id for row in queue["top_actions"])
    summary = client.get("/api/v1/supervisor/summary?ward_id=ward_3", headers=supervisor).json()
    assert summary["total_children"] == 5 and summary["tier_counts"]["RED"] == 1


def test_offline_registration_replay_audited_location_and_migration(unit_client) -> None:
    from app.models.core import HouseholdLocationUpdate, Illness, Risk, Thr
    from app.services.registration import IST
    from app.services.risk_engine import evaluate_child_risk

    client, sessions = unit_client
    worker = {"Authorization": f"Bearer {_login(client, 'usr_aww_3')}"}
    supervisor = {"Authorization": f"Bearer {_login(client, 'usr_sup_01')}"}
    uid_payload = _registration_payload()
    uid_payload["household"] = {}  # No GPS, works without a position.
    uid = uid_payload["registration_id"]
    child_id, hh_id = f"chd_{uid}", f"hh_{uid}"
    now = datetime.now(IST)
    cursor = client.get("/api/v1/sync/pull", headers=supervisor).json()["server_ts"]
    batch = {
        "device_id": "offline-test",
        "records": [{
            "table": "child_onboarding", "client_uuid": uid,
            "updated_at": (now - timedelta(hours=3)).isoformat(), "payload": uid_payload,
        }],
    }
    for _ in range(2):
        response = client.post("/api/v1/sync/push", headers=worker, json=batch)
        assert response.status_code == 200, response.text
        assert response.json()["accepted"] == 1
    event = {
        "event_id": str(uuid.uuid4()), "lat": 25.4, "lon": 82.8, "accuracy_m": 20,
        "expected_version": 1, "reason": "INITIAL_PIN_INACCURATE",
    }
    change = client.patch(f"/api/v1/households/{hh_id}/location", json=event, headers=worker)
    assert change.status_code == 200, change.text
    assert change.json()["audit"]["old_lon"] is None
    assert change.json()["audit"]["new_lon"] == 82.8
    assert client.patch(f"/api/v1/households/{hh_id}/location", json=event, headers=worker).status_code == 200
    linked = _registration_payload()
    linked["household"] = {"household_id": hh_id}
    linked["measurement"].update(visit_lat=26.0, visit_lon=82.8, accuracy_m=20)
    linked_response = client.post("/api/v1/children/onboard", headers=worker, json=linked)
    assert linked_response.status_code == 201, linked_response.text
    audit = client.get("/api/v1/supervisor/household-location-audit?ward_id=ward_3", headers=supervisor).json()
    assert audit["location_updates"][0]["event_id"] == event["event_id"]
    assert audit["out_of_range_visits"][0]["gps_status"] == "OUT_OF_RANGE"
    assert "lat" not in audit["out_of_range_visits"][0]
    assert client.get("/api/v1/supervisor/household-location-audit", headers=worker).status_code == 403

    with sessions() as db:
        for month in (now.date().replace(day=1), (now.date().replace(day=1) - timedelta(days=1)).replace(day=1)):
            db.add(Thr(child_id=child_id, ward_id="ward_3", period=month.strftime("%Y-%m"), entitled=True,
                       collected=False, miss_reason="FAMILY_ABSENT"))
        db.commit()
        risk, _ = evaluate_child_risk(db, child_id, now.date(), persist=False)
        assert "SILENT_DROPOFF" in risk.l2_flags
    migration = {"enrollment_status": "MIGRATED_OUT", "reason": "Family moved", "date": now.date().isoformat()}
    assert client.patch(f"/api/v1/children/{child_id}/status", json=migration, headers=worker).status_code == 200
    with sessions() as db:
        assert db.get(Child, child_id).status == "MIGRATED_OUT"
        assert "SILENT_DROPOFF" not in db.get(Risk, (child_id, now.date())).l2_flags
        assert db.query(HouseholdLocationUpdate).filter_by(household_id=hh_id).count() == 1
        assert db.query(Measurement).filter_by(child_id=child_id).count() == 1
        assert db.query(Illness).filter_by(child_id=child_id).count() == 1
    pull = client.get("/api/v1/sync/pull", params={"since": cursor}, headers=supervisor)
    records = pull.json()["records"]
    assert any(row["table"] == "household_location_updates" for row in records)
    assert {"children", "measurements", "households", "immunisation", "illness", "visits"} <= {row["table"] for row in records}
    visit = next(row["payload"] for row in records if row["table"] == "visits" and row["payload"]["child_id"] == child_id)
    assert visit["gps_status"] == "GPS_UNAVAILABLE" and "lat" not in visit


def test_field_followup_sync_and_ai_evidence(unit_client, monkeypatch):
    from app.services.llm_gateway import LLMResult

    client, _ = unit_client
    worker = {"Authorization": f"Bearer {_login(client, 'usr_aww_3')}"}
    outside = {"Authorization": f"Bearer {_login(client, 'usr_aww_4')}"}
    supervisor = {"Authorization": f"Bearer {_login(client, 'usr_sup_01')}"}

    def record(stage, followup_id=None, **fields):
        key = str(uuid.uuid4())
        return {
            "table": "visit_followup_events", "client_uuid": key, "updated_at": datetime.now(timezone.utc).isoformat(),
            "payload": {
                "followup_id": followup_id or key, "stage": stage, "child_id": "chd_e2e_1",
                "note": "Field note", **fields,
            },
        }

    def push(headers, event):
        response = client.post("/api/v1/sync/push", headers=headers, json={"device_id": "test", "records": [event]})
        assert response.status_code == 200, response.text
        return response.json()["accepted"]

    report = record("REPORTED", task="Check ration delivery", due="2026-10-22")
    followup_id = report["client_uuid"]
    assignment = record("ASSIGNED", followup_id, owner="SUPERVISOR", task="Check ration delivery", due="2026-10-22")
    confirmation = record("CONFIRMED", followup_id, note="Family received the ration")
    assert push(outside, report) == 0
    assert push(worker, report) == push(worker, report) == 1
    assert push(worker, confirmation) == 0
    assert push(worker, assignment) == 0

    outputs = iter([
        {"observation": "Ration unavailable", "task": "Check ration delivery", "due": "2026-10-22"},
        {"result": "CLARIFY", "script_quote": "सिर्फ माँ का दूध"},
        {"tool": "THR"},
        {"owner": "SUPERVISOR", "draft": "Please check ration availability."},
    ])

    def fake_llm(task, prompt, schema, validate):
        return LLMResult(validate(next(outputs)), "test", 0, 0)

    monkeypatch.setattr("app.api.v1.field_assist.llm_json", fake_llm)
    draft = client.post("/api/v1/field-assist/visit-draft", headers=worker, json={
        "transcript": "Ration unavailable. Check in a week.", "asof": "2026-10-15",
    }).json()
    assert draft["suggestion"]["due"] == "2026-10-22"
    teach_back = client.post("/api/v1/field-assist/teach-back", headers=worker, json={
        "script_id": "SUN_01_EBF_0_6M", "reply": "पानी पिलाएँ",
    }).json()
    assert teach_back["suggestion"]["script_quote"] == "सिर्फ माँ का दूध"
    investigation = f"/api/v1/field-assist/followups/{followup_id}/investigate"
    assert client.post(investigation, headers=worker).status_code == 403
    result = client.post(investigation, headers=supervisor).json()
    assert result["tool"] == "THR" and result["evidence"]["recorded_stockouts"] == 0
    assert result["suggestion"]["owner"] == "SUPERVISOR"

    assert push(supervisor, assignment) == 1
    assert push(supervisor, record("ASSIGNED", followup_id, owner="AWW", task="Duplicate", due="2026-10-22")) == 0
    assert push(outside, confirmation) == 0
    assert push(worker, confirmation) == 1
    for headers, expected in [(worker, 3), (supervisor, 3), (outside, 0)]:
        records = client.get("/api/v1/sync/pull", headers=headers).json()["records"]
        assert len([row for row in records if row["table"] == "visit_followup_events"]) == expected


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


def test_referral_sync_requires_confirmation_and_records_history(unit_client) -> None:
    client, sessions = unit_client
    headers = {"Authorization": f"Bearer {_login(client, 'usr_aww_3')}"}
    generated = {
        "table": "referrals", "client_uuid": str(uuid.uuid4()), "version": 1,
        "updated_at": "2026-10-15T09:00:00Z",
        "payload": {
            "ref_id": "ref_sync_confirm", "child_id": "chd_e2e_2", "ward_id": "ward_3",
            "facility_id": "fac_nrc_1", "created": "2026-10-15T09:00:00Z",
            "criteria": "Test referral", "status": "GENERATED",
        },
    }
    sent = {
        **generated, "version": 2, "updated_at": "2026-10-15T10:00:00Z",
        "payload": {**generated["payload"], "status": "SENT"},
    }

    def push(*records):
        response = client.post(
            "/api/v1/sync/push", headers=headers, json={"device_id": "test-device", "records": records},
        )
        assert response.status_code == 200, response.text
        return response.json()

    assert push(generated, sent)["rejected_indices"] == [1]
    sent["payload"]["sent_confirmed"] = True
    assert push(sent)["accepted"] == 1
    assert push(sent)["accepted"] == 1
    with sessions() as db:
        events = db.query(ReferralEvent).filter_by(ref_id="ref_sync_confirm").order_by(ReferralEvent.ts).all()
        assert [(event.status, event.actor) for event in events] == [
            ("GENERATED", "usr_aww_3"), ("SENT", "usr_aww_3"),
        ]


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
            with TestingSessionLocal() as db:
                household_id = db.query(Household).filter_by(ward_id="ward_3").first().household_id
            r_add = client.post(
                "/api/v1/children",
                headers=headers,
                json={
                    "child_id": "chd_temp_demo",
                    "household_id": household_id,
                    "ward_id": "ward_3",
                    "name": "Temp Child",
                    "dob": "2025-06-01",
                    "sex": "M",
                },
            )
            assert r_add.status_code == 201, r_add.text

            # A demo token cannot access an API after switching out of demo mode.
            monkeypatch.setenv("DEMO_MODE", "false")
            assert client.post("/api/v1/demo/reset", headers=headers).status_code == 401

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


def test_sync_push_accepts_vhsnd_and_supply_reports(unit_client) -> None:
    from app.models.core import SupplyReport, VhsndSession

    client, SessionLocal = unit_client
    headers = {"Authorization": f"Bearer {_login(client, 'usr_aww_3')}"}
    now_iso = datetime(2026, 10, 15, 11, 0, tzinfo=timezone.utc).isoformat()
    vhsnd_uuid = str(uuid.uuid4())
    supply_uuid = str(uuid.uuid4())

    r_push = client.post(
        "/api/v1/sync/push",
        headers=headers,
        json={
            "device_id": "dev_cp5",
            "records": [
                {
                    "table": "vhsnd_session",
                    "client_uuid": vhsnd_uuid,
                    "updated_at": now_iso,
                    "version": 1,
                    "payload": {
                        "session_id": "vhsnd_sync_1",
                        "ward_id": "ward_3",
                        "session_date": "2026-10-15",
                        "started_at": now_iso,
                        "n_due": 5,
                        "n_measured": 4,
                        "n_absent": 1,
                        "mode": "LIVE",
                    },
                },
                {
                    "table": "supply_reports",
                    "client_uuid": supply_uuid,
                    "updated_at": now_iso,
                    "version": 1,
                    "payload": {
                        "report_id": "sup_sync_1",
                        "ward_id": "ward_3",
                        "month": "2026-10",
                        "kind": "STOCKOUT",
                        "note": "THR packets short",
                        "reported_by": "usr_aww_3",
                        "reported_at": now_iso,
                        "status": "OPEN",
                    },
                },
            ],
        },
    )
    assert r_push.status_code == 200, r_push.text
    assert r_push.json()["accepted"] == 2

    with SessionLocal() as db:
        assert db.get(VhsndSession, "vhsnd_sync_1") is not None
        assert db.get(SupplyReport, "sup_sync_1") is not None


def test_replay_frames_and_practice_case_sync_checkpoint4(unit_client, monkeypatch: pytest.MonkeyPatch) -> None:
    from app.models.core import Child, TrainingProgress, User
    from app.models.derived import WardMetricsWeekly
    from app.models.hero import RiskSnapshotWeekly

    client, SessionLocal = unit_client
    with SessionLocal() as db:
        db.add(
            Child(
                child_id="chd_prac_ignored",
                household_id="hh_3_1",
                ward_id="ward_3",
                name="Practice Child",
                dob=date(2025, 1, 1),
                sex="F",
                is_practice=True,
                client_uuid=str(uuid.uuid4()),
                updated_at=datetime(2026, 10, 15, 9, 0, tzinfo=timezone.utc),
                version=1,
            )
        )
        db.add(RiskSnapshotWeekly(child_id="chd_e2e_1", week="2026-W42", tier="YELLOW", l2_flags=["FLATLINE"]))
        db.add(RiskSnapshotWeekly(child_id="chd_prac_ignored", week="2026-W42", tier="RED", l2_flags=[]))
        db.add(
            WardMetricsWeekly(
                ward_id="ward_3",
                week="2026-W42",
                drift_rate=0.22,
                drift_n=6,
                cluster_flag=True,
                thr_uptake=0.85,
                dq_flags={},
            )
        )
        db.commit()

    aww_headers = {"Authorization": f"Bearer {_login(client, 'usr_aww_3')}"}
    sup_headers = {"Authorization": f"Bearer {_login(client, 'usr_sup_01')}"}

    monkeypatch.setenv("FEATURE_REPLAY", "false")
    assert client.get("/api/v1/replay/frames?ward_id=ward_3", headers=aww_headers).status_code == 404

    monkeypatch.setenv("FEATURE_REPLAY", "true")
    # AWW cannot inspect another ward
    assert client.get("/api/v1/replay/frames?ward_id=ward_4", headers=aww_headers).status_code == 403

    r_frames = client.get(
        "/api/v1/replay/frames?ward_id=ward_3&from=2026-10-01&to=2026-10-20",
        headers=sup_headers,
    )
    assert r_frames.status_code == 200, r_frames.text
    frames = r_frames.json()["frames"]
    assert len(frames) == 1
    assert frames[0]["week"] == "2026-W42"
    assert frames[0]["total_children"] == 1  # practice child excluded
    assert frames[0]["tier_counts"]["YELLOW"] == 1
    assert frames[0]["tier_counts"]["RED"] == 0
    assert frames[0]["cluster_flag"] is True

    # F7 practice_case sync updates TrainingProgress without touching Child count
    child_cnt_before = 0
    with SessionLocal() as db:
        child_cnt_before = db.query(Child).count()
    now_iso = datetime(2026, 10, 15, 12, 0, tzinfo=timezone.utc).isoformat()
    r_pc = client.post(
        "/api/v1/sync/push",
        headers=aww_headers,
        json={
            "device_id": "dev_abhyas",
            "records": [
                {
                    "table": "practice_case",
                    "client_uuid": str(uuid.uuid4()),
                    "updated_at": now_iso,
                    "version": 1,
                    "payload": {"case_id": "ABHYAS_01_MEASURE", "passed": True},
                }
            ],
        },
    )
    assert r_pc.status_code == 200, r_pc.text
    assert r_pc.json()["accepted"] == 1
    with SessionLocal() as db:
        assert db.query(Child).count() == child_cnt_before
        tp = db.query(TrainingProgress).filter_by(user_id="usr_aww_3", module="ABHYAS_01_MEASURE").first()
        assert tp is not None
        assert tp.status == "PASSED"
        assert db.get(User, "usr_aww_3") is not None


def test_impact_poochhiye_counselling_plays_and_audio_manifest(
    unit_client,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from app.models.core import Risk
    from app.models.hero import CounsellingPlay

    client, SessionLocal = unit_client
    with SessionLocal() as db:
        # Add clean recovery pair >=21d apart for chd_e2e_1 (9.1 kg at 70 cm vs earlier 2026-09-15)
        db.add(
            Measurement(
                meas_id="meas_imp_base",
                child_id="chd_e2e_2",
                ward_id="ward_3",
                date=date(2026, 9, 10),
                measured_at=datetime(2026, 9, 10, 9, 0, tzinfo=timezone.utc),
                age_days=615,
                weight_kg=6.8,
                len_ht_cm=70.0,
                meas_type="LENGTH",
                muac_cm=11.8,  # YELLOW MAM
                oedema=False,
                client_uuid=str(uuid.uuid4()),
                updated_at=datetime(2026, 9, 10, 9, 0, tzinfo=timezone.utc),
                version=1,
            )
        )
        db.add(
            Measurement(
                meas_id="meas_imp_good",
                child_id="chd_e2e_2",
                ward_id="ward_3",
                date=date(2026, 10, 12),
                measured_at=datetime(2026, 10, 12, 9, 0, tzinfo=timezone.utc),
                age_days=647,
                weight_kg=8.6,
                len_ht_cm=70.5,
                meas_type="LENGTH",
                muac_cm=13.2,  # GREEN
                oedema=False,
                client_uuid=str(uuid.uuid4()),
                updated_at=datetime(2026, 10, 12, 9, 0, tzinfo=timezone.utc),
                version=1,
            )
        )
        db.add(
            Risk(
                child_id="chd_e2e_1",
                asof=date(2026, 10, 12),
                l1_class="NORMAL",
                l2_flags=["FLATLINE"],
                p30=0.35,
                p60=0.45,
                tier="YELLOW",
                action_code="ACT_FLATLINE",
            )
        )
        db.commit()

    aww_headers = {"Authorization": f"Bearer {_login(client, 'usr_aww_3')}"}
    sup_headers = {"Authorization": f"Bearer {_login(client, 'usr_sup_01')}"}

    # 1. F4 sync push for counselling_plays + GET /content/audio_manifest
    now_iso = datetime(2026, 10, 15, 13, 0, tzinfo=timezone.utc).isoformat()
    r_play = client.post(
        "/api/v1/sync/push",
        headers=aww_headers,
        json={
            "device_id": "dev_sunaiye",
            "records": [
                {
                    "table": "counselling_plays",
                    "client_uuid": str(uuid.uuid4()),
                    "updated_at": now_iso,
                    "version": 1,
                    "payload": {
                        "play_id": "play_e2e_1",
                        "child_id": "chd_e2e_1",
                        "audio_id": "SUN_05_NRC_COUNSELLING",
                        "ts": now_iso,
                        "completed": True,
                    },
                }
            ],
        },
    )
    assert r_play.status_code == 200, r_play.text
    assert r_play.json()["accepted"] == 1
    with SessionLocal() as db:
        cp = db.get(CounsellingPlay, "play_e2e_1")
        assert cp is not None
        assert cp.audio_id == "SUN_05_NRC_COUNSELLING"
        assert cp.completed is True

    r_manifest = client.get("/api/v1/content/audio_manifest", headers=aww_headers)
    assert r_manifest.status_code == 200, r_manifest.text
    manifest = r_manifest.json()
    assert len(manifest["assets"]) == 9
    assert manifest["assets"][0]["script_id"].startswith("SUN_")

    # 2. F6 impact endpoints (RBAC + clean non-practice metrics + supervisor verify)
    assert client.get("/api/v1/impact/me?ward_id=ward_4", headers=aww_headers).status_code == 403
    assert client.get("/api/v1/supervisor/impact", headers=aww_headers).status_code == 403

    r_imp_me = client.get("/api/v1/impact/me?month=2026-10", headers=aww_headers)
    assert r_imp_me.status_code == 200, r_imp_me.text
    imp_data = r_imp_me.json()
    assert imp_data["ward_id"] == "ward_3"
    assert imp_data["flagged_early"] == 1
    assert imp_data["improved"] == 1
    assert imp_data["counselling_plays"] == 1
    assert imp_data["verified_at"] is None

    r_sup_imp = client.get("/api/v1/supervisor/impact?month=2026-10", headers=sup_headers)
    assert r_sup_imp.status_code == 200, r_sup_imp.text
    sup_imp_body = r_sup_imp.json()
    assert sup_imp_body["non_ranking"] is True
    assert len(sup_imp_body["items"]) == 2

    r_verify = client.post(
        "/api/v1/supervisor/impact/usr_aww_3/verify",
        headers=sup_headers,
        json={"month": "2026-10", "praise_note": "बढ़िया फॉलो-अप कार्य!"},
    )
    assert r_verify.status_code == 200, r_verify.text
    assert r_verify.json()["verified_at"] is not None
    assert r_verify.json()["praise_note"] == "बढ़िया फॉलो-अप कार्य!"
    assert client.get("/api/v1/impact/me?month=2026-10", headers=aww_headers).json()["verified_at"] is not None

    # 3. F18 Poochhiye Q&A (grounded Hindi answer + 0.42 refusal gate + feature flag)
    monkeypatch.setenv("LLM_PROVIDER_ORDER", "")
    r_qa_ok = client.post(
        "/api/v1/qa/poochhiye",
        headers=aww_headers,
        json={"question": "6 महीने से छोटे बच्चे को क्या पानी या माँ का दूध दें?"},
    )
    assert r_qa_ok.status_code == 200, r_qa_ok.text
    qa_ok = r_qa_ok.json()
    assert qa_ok["refused"] is False
    assert qa_ok["grounded"] is True
    assert qa_ok["similarity_score"] >= 0.42
    assert len(qa_ok["citations"]) >= 1

    r_qa_refuse = client.post(
        "/api/v1/qa/poochhiye",
        headers=aww_headers,
        json={"question": "Share market bitcoin crypto trading advise"},
    )
    assert r_qa_refuse.status_code == 200, r_qa_refuse.text
    qa_refuse = r_qa_refuse.json()
    assert qa_refuse["refused"] is True
    assert qa_refuse["grounded"] is False
    assert qa_refuse["citations"] == []

    question = "व्हाट टू फीड एट 3 मंथ्स"
    qa_feeding = client.post(
        "/api/v1/qa/poochhiye", headers=aww_headers, json={"question": question}
    ).json()
    assert qa_feeding["grounded"] is True
    assert qa_feeding["citations"][0]["chunk_id"] == "KB_15_IYCF_EBF"
    assert "breast milk" in qa_feeding["answer_en"]

    def unexpected_provider(*args, **kwargs):
        pytest.fail("Out-of-scope questions must not reach the provider")

    monkeypatch.setattr("app.services.llm_gateway.llm_json", unexpected_provider)
    r_general = client.post(
        "/api/v1/qa/poochhiye",
        headers=aww_headers,
        json={"question": "What is photosynthesis?"},
    )
    assert r_general.status_code == 200, r_general.text
    general = r_general.json()
    assert general["mode"] == "REFUSED"
    assert general["refused"] is True
    assert general["grounded"] is False
    assert general["citations"] == []

    monkeypatch.setenv("FEATURE_POOCHHIYE", "false")
    assert (
        client.post(
            "/api/v1/qa/poochhiye",
            headers=aww_headers,
            json={"question": "SAM MUAC"},
        ).status_code
        == 404
    )


def test_whatif_and_content_endpoints(
    unit_client,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from app.models.core import Attendance, Household, Illness, Thr

    client, SessionLocal = unit_client
    with SessionLocal() as db:
        db.add(Household(household_id="hh_4_1", ward_id="ward_4", wealth_q=2, migrant_flag=False))
        db.add(
            Child(
                child_id="chd_ward4_wi",
                household_id="hh_4_1",
                ward_id="ward_4",
                name="Ward4 Child",
                name_hi="वार्ड4 बच्चा",
                dob=date(2025, 1, 1),
                sex="F",
                lbw=False,
                is_scripted=False,
                is_practice=False,
                client_uuid=str(uuid.uuid4()),
                updated_at=datetime(2026, 10, 15, 9, 0, tzinfo=timezone.utc),
                version=1,
            )
        )
        db.add(
            Measurement(
                meas_id="meas_wi_1",
                child_id="chd_e2e_1",
                ward_id="ward_3",
                date=date(2026, 9, 15),
                measured_at=datetime(2026, 9, 15, 9, 0, tzinfo=timezone.utc),
                age_days=622,
                weight_kg=8.4,
                len_ht_cm=75.5,
                meas_type="LENGTH",
                muac_cm=12.9,
                oedema=False,
                z_wfh=-1.6,
                z_wfa=-1.7,
                z_hfa=-1.1,
                l1_class="NORMAL",
                client_uuid=str(uuid.uuid4()),
                updated_at=datetime(2026, 9, 15, 9, 0, tzinfo=timezone.utc),
                version=1,
            )
        )
        db.add(
            Measurement(
                meas_id="meas_wi_2",
                child_id="chd_e2e_1",
                ward_id="ward_3",
                date=date(2026, 10, 15),
                measured_at=datetime(2026, 10, 15, 9, 0, tzinfo=timezone.utc),
                age_days=652,
                weight_kg=8.4,
                len_ht_cm=75.5,
                meas_type="LENGTH",
                muac_cm=12.9,
                oedema=False,
                z_wfh=-1.8,
                z_wfa=-1.8,
                z_hfa=-1.1,
                l1_class="NORMAL",
                client_uuid=str(uuid.uuid4()),
                updated_at=datetime(2026, 10, 15, 9, 0, tzinfo=timezone.utc),
                version=1,
            )
        )
        db.add(
            Thr(
                child_id="chd_e2e_1",
                period="2026-10",
                ward_id="ward_3",
                entitled=True,
                collected=False,
                miss_reason="MIGRATION",
            )
        )
        db.add(
            Attendance(
                child_id="chd_e2e_1",
                date=date(2026, 10, 14),
                present=False,
                hcm_taken=False,
                lethargic=False,
            )
        )
        db.add(
            Illness(
                ill_id="ill_wi_1",
                child_id="chd_e2e_1",
                ward_id="ward_3",
                start=date(2026, 10, 12),
                type="DIARRHOEA",
                severity="MODERATE",
            )
        )
        db.commit()

    aww_headers = {"Authorization": f"Bearer {_login(client, 'usr_aww_3')}"}

    # Stretch flags default to False -> /content/foods and /whatif return 404 until enabled
    assert client.get("/api/v1/content/foods", headers=aww_headers).status_code == 404
    assert (
        client.post(
            "/api/v1/child/chd_e2e_1/whatif",
            headers=aww_headers,
            json={"thrCollected": True},
        ).status_code
        == 404
    )

    monkeypatch.setenv("FEATURE_ABHYAS", "true")
    monkeypatch.setenv("FEATURE_FOODS", "true")
    monkeypatch.setenv("FEATURE_VACCINES", "true")
    monkeypatch.setenv("FEATURE_WHATIF", "true")

    r_abh = client.get("/api/v1/content/abhyas", headers=aww_headers)
    assert r_abh.status_code == 200, r_abh.text
    assert len(r_abh.json()["practice_cases"]) == 8
    assert len(r_abh.json()["spot_the_error_quiz"]) == 6

    r_foods = client.get("/api/v1/content/foods?age_months=10&tag=FLATLINE", headers=aww_headers)
    assert r_foods.status_code == 200, r_foods.text
    food_items = r_foods.json()["items"]
    assert len(food_items) >= 3
    assert all(float(it["min_months"]) <= 10.0 <= float(it["max_months"]) for it in food_items)

    r_vacc = client.get("/api/v1/content/vaccines", headers=aww_headers)
    assert r_vacc.status_code == 200, r_vacc.text
    assert len(r_vacc.json()) >= 25

    # Cross-ward access blocked
    assert (
        client.post(
            "/api/v1/child/chd_ward4_wi/whatif",
            headers=aww_headers,
            json={"thrCollected": True},
        ).status_code
        == 403
    )

    r_wi = client.post(
        "/api/v1/child/chd_e2e_1/whatif?asof=2026-10-15",
        headers=aww_headers,
        json={
            "thrCollected": True,
            "attendanceImproved": True,
            "vaccinesUpToDate": True,
            "illnessPrevented": True,
        },
    )
    assert r_wi.status_code == 200, r_wi.text
    wi = r_wi.json()
    assert wi["p30_after"] <= wi["p30_before"]
    assert wi["delta"] >= 0.0
    assert wi["tier_unchanged"] is True
    assert wi["disclaimer_hi"] == "अनुमान · असली नतीजा बदल सकता है"


def test_praise_draft_uses_aggregates_and_requires_supervisor_send(unit_client, monkeypatch):
    from types import SimpleNamespace
    from app.services import impact

    client, _ = unit_client
    worker = {"Authorization": f"Bearer {_login(client, 'usr_aww_3')}"}
    supervisor = {"Authorization": f"Bearer {_login(client, 'usr_sup_01')}"}
    prompts = []

    def gateway(_task, prompt, _schema, validate):
        prompts.append(prompt)
        return SimpleNamespace(out=validate({"praise_hi": "नियमित फॉलो-अप के लिए शाबाश।"}))

    monkeypatch.setattr(impact, "llm_json", gateway)
    route = "/api/v1/supervisor/impact/ward_3/draft-praise?month=2026-10"
    assert client.post(route, headers=worker).status_code == 403
    draft = client.post(route, headers=supervisor)
    assert draft.status_code == 200, draft.text
    assert len(prompts) == 1
    assert "ward_3" not in prompts[0] and "usr_aww" not in prompts[0] and "chd_" not in prompts[0]
    assert "on_time_pct" in prompts[0] and "red_to_yellow" in prompts[0]

    view = "/api/v1/impact/me?month=2026-10"
    assert client.get(view, headers=worker).json()["praise_note"] is None
    text = draft.json()["praise_hi"]
    sent = client.post(
        "/api/v1/supervisor/impact/ward_3/verify", headers=supervisor,
        json={"month": "2026-10", "praise_note": text},
    )
    assert sent.status_code == 200, sent.text
    assert client.get(view, headers=worker).json()["praise_note"] == text


def _choose_impact_coaching(prompt):
    data = json.loads(prompt.split("\n", 1)[1])
    feedback_hi, feedback_en = data["achievement_pairs"][-1]
    next_focus_hi, next_focus_en = data["next_focus_pairs"][0]
    return {
        "feedback_hi": feedback_hi, "feedback_en": feedback_en,
        "next_focus_hi": next_focus_hi, "next_focus_en": next_focus_en,
        "citation_ids": data["citation_ids"],
    }


def test_impact_coaching_api_serves_fallback_then_reuses_validated_ward_feedback(unit_client, monkeypatch):
    from types import SimpleNamespace
    from app.models.core import Risk, Thr, Visit
    from app.models.derived import DqEvent, ReadinessStatus
    from app.models.hero import CounsellingPlay
    from app.services import impact

    client, sessions = unit_client
    worker = {"Authorization": f"Bearer {_login(client, 'usr_aww_3')}"}
    supervisor = {"Authorization": f"Bearer {_login(client, 'usr_sup_01')}"}
    monkeypatch.setattr(impact, "_FEEDBACK_CACHE", {})
    at = datetime(2026, 10, 15, 9, tzinfo=timezone.utc)
    with sessions() as db:
        db.add_all([
            Child(child_id="chd_coaching_practice", ward_id="ward_3", household_id="hh_3_1",
                  name="PRIVATE_PRACTICE_NAME", dob=date(2025, 1, 1), sex="F", is_practice=True),
            Risk(child_id="chd_coaching_practice", asof=at.date(), tier="RED", l1_class="SAM",
                 l2_flags=["DANGER_SIGN"], p30=0.5, p60=0.5, action_code="practice"),
            Thr(child_id="chd_e2e_1", period="2026-10", entitled=True, collected=False, miss_reason="STOCKOUT"),
            Thr(child_id="chd_e2e_2", period="2026-10", entitled=True, collected=False, miss_reason="FAMILY_ABSENT"),
            CounsellingPlay(play_id="play_coaching", child_id="chd_e2e_1", audio_id="demo_audio", ts=at, completed=True),
            CounsellingPlay(play_id="play_coaching_practice", child_id="chd_coaching_practice", audio_id="demo_audio",
                            ts=at, completed=True),
            Visit(visit_id="visit_coaching", child_id="chd_e2e_1", planned=at.date(), actual=at.date(),
                  type="HOME_VISIT", gps_status="VERIFIED", lat=12.345678, lng=34.567891),
            DqEvent(dq_id="dq_coaching", ward_id="ward_3", detected_at=at, type="HEAPING", resolved=False),
            ReadinessStatus(user_id="usr_aww_3", asof=at.date(), status="FIELD_READY"),
        ])
        db.get(User, "usr_aww_3").abhyas_completed = True
        db.commit()

    calls = []

    def gateway(task, prompt, schema, validate):
        assert task == "impact_coach"
        assert all(value not in prompt for value in (
            "12.345678", "34.567891", "PRIVATE_PRACTICE_NAME", "chd_e2e", "usr_aww", "ward_3", "DANGER_SIGN",
        ))
        context = json.loads(prompt.split("\n", 1)[1])["ward_context"]
        assert context["thr_stockout"] == context["thr_family_absent"] == 1
        assert context["unresolved_dq"] == 1 and context["heaping_warning"]
        assert context["abhyas_completed"] and context["readiness"] == "FIELD_READY"
        assert context["counselling_plays"] == 1
        calls.append(prompt)
        return SimpleNamespace(out=validate(_choose_impact_coaching(prompt)))

    monkeypatch.setattr(impact, "llm_json", gateway)
    path = "/api/v1/impact/me?month=2026-10"
    first = client.get(path, headers=worker).json()
    assert first["feedback_mode"] == "DETERMINISTIC_RAG"
    assert first["top_triggers"][0] == "SAM"
    assert first["focus_signals"]["SAM"] == 2
    assert first["citations"]
    assert all(first[key] for key in impact._COACH_FIELDS)
    assert "ranking_score" not in first
    assert first["children_followed"] == first["counselling_plays"] == 1

    second = client.get(path, headers=worker).json()
    assert second["feedback_mode"] == "ONLINE_LLM_RAG"
    assert second["feedback_en"] != first["feedback_en"]
    assert client.get(path, headers=worker).json() == second
    other_month = client.get("/api/v1/impact/me?month=2026-09", headers=worker).json()
    assert other_month["feedback_mode"] == "DETERMINISTIC_RAG"

    summary = client.get("/api/v1/supervisor/impact?month=2026-10", headers=supervisor).json()
    empty = next(row for row in summary["items"] if row["ward_id"] == "ward_4")
    assert summary["non_ranking"]
    assert all(row["feedback_mode"] == "DETERMINISTIC_RAG" for row in summary["items"])
    assert empty["top_triggers"] == []
    assert empty["children_followed"] == 0
    assert "Small steps count" in empty["feedback_en"]
    assert not impact._REJECTED_LANGUAGE.search(empty["feedback_hi"] + empty["next_focus_en"])
    assert len(calls) == 1


@pytest.mark.parametrize(("field", "invalid"), [
    ("feedback_en", "You followed 99 children."),
    ("feedback_hi", "आपने ९९ बच्चों की देखभाल की।"),
    ("feedback_en", "You are the best worker at this rank."),
    ("feedback_hi", "सबसे खराब वार्ड का रैंक।"),
    ("next_focus_en", "There is an outbreak."),
    ("next_focus_hi", "महामारी और प्रकोप की खबर।"),
    ("next_focus_en", "Give ibuprofen."),
    ("feedback_en", "You helped. Keep it up. Thanks."),
    ("citation_ids", ["unretrieved"]),
])
def test_impact_coaching_rejects_unsafe_model_output(monkeypatch, field, invalid):
    from types import SimpleNamespace
    from app.services import impact

    metrics = {"children_followed": 2}
    context = {"top_triggers": ["DIARRHOEA"]}
    citations = impact._coach_citations(context["top_triggers"])

    def gateway(task, prompt, schema, validate):
        raw = {**_choose_impact_coaching(prompt), field: invalid}
        with pytest.raises(ValueError):
            validate(raw)
        return SimpleNamespace(out=raw)  # The service also checks a gateway return independently.

    monkeypatch.setattr(impact, "llm_json", gateway)
    data = impact.generate_impact_feedback(metrics, context, citations)
    assert data == impact.generate_impact_feedback(metrics, context, citations, use_llm=False)
    assert data["feedback_mode"] == "DETERMINISTIC_RAG"
    assert "ORS and zinc" in data["next_focus_en"]
    assert all(impact._valid_coach_text(data[key], metrics) for key in impact._COACH_FIELDS)


def test_impact_coaching_schedules_only_once_and_discards_late_results(monkeypatch):
    from types import SimpleNamespace
    from app.services import impact

    monkeypatch.setattr(impact, "_FEEDBACK_CACHE", {})
    tasks = []
    calls = []
    clock = iter([0.0, 10.1])
    monkeypatch.setattr(impact, "monotonic", lambda: next(clock))

    def gateway(task, prompt, schema, validate):
        calls.append(task)
        return SimpleNamespace(out=validate(_choose_impact_coaching(prompt)))

    monkeypatch.setattr(impact, "llm_json", gateway)
    metrics = {"month": "2026-10", "children_followed": 2}
    context = {"top_triggers": ["FLATLINE"]}
    first = impact._feedback_for_request("ward_3", metrics, context, True, tasks.append)
    assert impact._feedback_for_request("ward_3", metrics, context, True, tasks.append) == first
    assert not calls and len(tasks) == 1
    tasks.pop()()
    assert impact._feedback_for_request("ward_3", metrics, context, True, tasks.append) == first
    assert calls == ["impact_coach"] and not tasks


def test_every_deterministic_impact_focus_uses_safe_text_and_real_citations():
    from app.services import impact

    for trigger in impact._coach_templates()["focus"]:
        for count in (0, 1, 2):
            metrics = {"children_followed": count}
            citations = impact._coach_citations([trigger])
            data = impact.generate_impact_feedback(metrics, {"top_triggers": [trigger]}, citations, use_llm=False)
            assert data["citations"], trigger
            assert all(impact._valid_coach_text(data[key], metrics) for key in impact._COACH_FIELDS), trigger


def test_impact_feedback_explains_follow_up_and_early_signals_instead_of_repeating_the_roster():
    from app.services import impact

    metrics = {"children_followed": 54, "flagged_early": 19, "actions_closed": 5}
    context = {"top_triggers": ["SAM"], "trigger_counts": {"SAM": 2}}
    data = impact.generate_impact_feedback(metrics, context, impact._coach_citations(["SAM"]), use_llm=False)
    assert "5 दर्ज फॉलो-अप" in data["feedback_hi"] and "19 बच्चों" in data["feedback_hi"]
    assert "54" not in data["feedback_en"]
    assert data["focus_signals"] == {"SAM": 2}
    assert "Record the agreed date" in data["next_focus_en"]
    assert all(impact._valid_coach_text(data[key], metrics) for key in impact._COACH_FIELDS)


def test_impact_story_api_keeps_names_out_of_polish_and_resolves_them_afterward(unit_client, monkeypatch):
    from types import SimpleNamespace
    from app.models.core import AshaNote, Risk, Visit
    from app.services import impact_story

    client, sessions = unit_client
    worker = {"Authorization": f"Bearer {_login(client, 'usr_aww_3')}"}
    monkeypatch.setattr(impact_story, "_STORY_CACHE", {})
    with sessions() as db:
        child = db.get(Child, "chd_e2e_1")
        child.name_hi, child.name = "आशा निजीउपनाम", "Asha SecretSurname"
        next_child = db.get(Child, "chd_e2e_2")
        next_child.name_hi, next_child.name = "रवि गुप्त", "Ravi OtherSurname"
        db.add_all([
            Risk(child_id=child.child_id, asof=date(2026, 10, 8), tier="YELLOW", l1_class="MAM",
                 p30=0.4, p60=0.4, action_code="ACT_YELLOW_1"),
            Risk(child_id=child.child_id, asof=date(2026, 10, 17), tier="GREEN", l1_class="NORMAL",
                 p30=0.1, p60=0.1, action_code="ACT_GREEN_1"),
            Visit(visit_id="impact_story_visit", child_id=child.child_id, user_id="usr_aww_3",
                  planned=date(2026, 10, 13), actual=date(2026, 10, 13), type="HOME_VISIT",
                  lat=12.345678, lng=34.567891),
            AshaNote(note_id="impact_story_note", child_id=child.child_id, ward_id="ward_3",
                     date=date(2026, 10, 13), text_hi="PRIVATE_HANDOFF", author="usr_aww_3"),
        ])
        db.commit()

    calls = []

    def gateway(task, prompt, schema, validate):
        assert task == "impact_story"
        assert all(value not in prompt for value in (
            "आशा", "Asha", "रवि", "Ravi", "Surname", "PRIVATE_HANDOFF", "chd_e2e_1",
            "12.345678", "34.567891", "usr_aww_3", "ward_3",
        ))
        payload = json.loads(prompt.split("\n", 1)[1])
        assert payload["story"]["facts"]["child"] == "{child_1}"
        assert payload["story"]["next_child"] == "{child_2}"
        assert len(payload["style_examples"]) == 4
        raw = dict(zip(impact_story._FIELDS, (*payload["praise_pairs"][0], *payload["next_step_pair"])))
        calls.append(prompt)
        return SimpleNamespace(out=validate(raw))

    monkeypatch.setattr(impact_story, "llm_json", gateway)
    path = "/api/v1/impact/me?include_story=true&asof=2026-10-20"
    response = client.get(path, headers=worker)
    assert response.status_code == 200, response.text
    first = response.json()["story"]
    assert first["story_type"] == "RECOVERY"
    assert first["window_start"] == "2026-10-07" and first["window_end"] == "2026-10-20"
    assert first["feedback_mode"] == "DETERMINISTIC_RAG"
    assert "Asha" in first["praise_en"] and "आशा" in first["praise_hi"]
    assert "Ravi" in first["next_step_en"] and "Surname" not in first["praise_en"]
    assert "{" not in first["praise_hi"] + first["next_step_en"]
    assert len(first["citations"]) == 1
    assert client.get(path + "&ward_id=ward_4", headers=worker).status_code == 403

    second = client.get(path, headers=worker).json()["story"]
    assert second["feedback_mode"] == "ONLINE_LLM_RAG"
    assert client.get(path, headers=worker).json()["story"] == second
    assert len(calls) == 1


def test_practice_completion_reaches_supervisor_readiness(unit_client):
    from app.services.readiness import PRACTICE_CASE_IDS

    client, _ = unit_client
    worker = {"Authorization": f"Bearer {_login(client, 'usr_aww_3')}"}
    supervisor = {"Authorization": f"Bearer {_login(client, 'usr_sup_01')}"}
    records = [
        {
            "table": "practice_case",
            "client_uuid": str(uuid.uuid4()),
            "updated_at": "2026-10-15T10:00:00Z",
            "payload": {"case_id": case, "passed": True},
        }
        for case in [*PRACTICE_CASE_IDS, "unpublished"]
    ]
    pushed = client.post(
        "/api/v1/sync/push", headers=worker,
        json={"device_id": "practice-test", "records": records},
    )
    assert pushed.status_code == 200, pushed.text
    assert pushed.json()["accepted"] == len(PRACTICE_CASE_IDS)
    assert pushed.json()["conflicts"] == [records[-1]["client_uuid"]]
    rows = client.get("/api/v1/supervisor/readiness", headers=supervisor).json()["awws"]
    trained = next(row for row in rows if row["user_id"] == "usr_aww_3")
    assert trained["abhyas_completed"] and trained["badge_on"]
    assert trained["modules_completed"] >= len(PRACTICE_CASE_IDS)


@pytest.mark.parametrize(("question", "operational", "clinical"), [
    ("मेरे वार्ड में कितने लाल बच्चे हैं?", {"queue"}, set()),
    ("Mere ward mein kitne bachche laal hain?", {"queue"}, set()),
    ("Which children have overdue vaccinations?", {"vaccines"}, set()),
    ("Kis bachche ka teeka bakaya hai?", {"vaccines"}, set()),
    ("Mere ward mein ration ka stockout kya hai?", {"thr"}, set()),
    ("कितने रेफरल बाकी हैं?", {"referrals"}, set()),
    ("दस्त में क्या करें?", set(), {"diarrhoea"}),
    ("Ward mein dast ke cases kitne hain aur kya kare?", {"diarrhoea"}, {"diarrhoea"}),
    ("What is photosynthesis?", set(), set()),
    ("Why is the sky red?", set(), set()),
])
def test_poochhiye_multilingual_intents(question, operational, clinical):
    from app.services.poochhiye_intent import detect_poochhiye_intent

    intent = detect_poochhiye_intent(question)
    assert intent.operational == operational
    assert intent.clinical == clinical


def test_poochhiye_weight_count_uses_latest_scoped_measurements(unit_client, monkeypatch):
    client, sessions = unit_client
    worker = {"Authorization": f"Bearer {_login(client, 'usr_aww_3')}"}
    supervisor = {"Authorization": f"Bearer {_login(client, 'usr_sup_01')}"}
    cutoff = date(2026, 10, 15)
    llm_calls = []
    monkeypatch.setattr("app.services.llm_gateway.llm_json", lambda task, *args: llm_calls.append(task))

    with sessions() as db:
        db.add(Household(household_id="hh_weight_4", ward_id="ward_4", wealth_q=2))
        db.add(Child(child_id="chd_weight_other", ward_id="ward_4", household_id="hh_weight_4", dob=date(2025, 1, 1), sex="F"))
        for index, (child, day, hour, weight, practice, deleted) in enumerate((
            ("chd_e2e_1", 1, 9, 3.5, False, False),
            ("chd_e2e_1", 15, 9, 7, False, False),
            ("chd_e2e_1", 15, 10, 4.5, False, False),
            ("chd_e2e_1", 16, 9, 7.5, False, False),
            ("chd_e2e_2", 15, 9, 5, False, False),
            ("chd_e2e_2", 15, 10, 3, True, False),
            ("chd_e2e_2", 15, 11, 3, False, True),
            ("chd_e2e_3", 15, 9, 6, False, False),
            ("chd_weight_other", 15, 9, 4, False, False),
        )):
            at = datetime(2026, 10, day, hour, tzinfo=timezone.utc)
            db.add(Measurement(
                meas_id=f"qa_weight_{index}", child_id=child, date=at.date(), measured_at=at,
                age_days=620, weight_kg=weight, len_ht_cm=68, meas_type="LENGTH",
                is_practice=practice, deleted_at=at if deleted else None,
            ))
        db.commit()

    def ask(question, headers=worker, **params):
        response = client.post("/api/v1/qa/poochhiye", headers=headers, json={
            "question": question, "asof": cutoff.isoformat(), **params,
        })
        assert response.status_code == 200, response.text
        return response.json()

    for question, op, threshold, matched in (
        ("कितने बच्चों का वजन 5 किलो से कम है?", "lt", 5, 1),
        ("मेरे वार्ड में कितने बच्चों का वज़न ५ किलो या उससे कम है?", "lte", 5, 2),
        ("Mere ward mein kitne bachchon ka vajan paanch kilo se kam hai?", "lt", 5, 1),
        ("How many children in my ward weigh under 4.5kg?", "lt", 4.5, 0),
        ("How many children weigh at least 5000 grams?", "gte", 5, 2),
        ("How many children weigh more than 5 kg?", "gt", 5, 1),
    ):
        data = ask(question)
        assert data["mode"] == "WARD_FACTS", data
        assert data["trace"] == [{"tool": "weight_count", "asof": cutoff.isoformat()}]
        assert data["ward_facts"] == {"weight_count": {
            "comparison": op, "threshold_kg": threshold, "active_children": 4,
            "measured_children": 3, "matching_children": matched,
        }}
        count_phrase = "1 child weighs" if matched == 1 else f"{matched} children weigh"
        assert count_phrase in data["answer_en"]
        assert "3 of 4" in data["answer_en"]

    sector = ask("How many children weigh under 5 kg in the sector?", supervisor)
    assert sector["ward_facts"]["weight_count"]["matching_children"] == 2
    empty = ask("How many children weigh under 5 kg?", supervisor, asof="2026-09-01", ward_id="ward_4")
    assert "None of the 1 active children" in empty["answer_en"]
    for transcript, corrected in (
        ("कितने बच्चों का वजन 5 क से कम है", "कितने बच्चों का वजन 5 किलो से कम है"),
        ("कितने बच्चों का वजन ५ से कम है?", "कितने बच्चों का वजन 5 किलो से कम है"),
        ("How many children weigh under 5 k?", "how many children weigh under 5 kg"),
    ):
        confirm = ask(transcript)
        assert confirm["mode"] == "CLARIFY_WEIGHT"
        assert not confirm["refused"]
        assert not confirm["grounded"]
        assert confirm["suggested_question"] == corrected
        assert confirm["ward_facts"] == {}
        assert confirm["trace"] == []
        assert ask(corrected)["ward_facts"]["weight_count"]["matching_children"] == 1

    for question in (
        "कितने बच्चों का वजन कम है?",
        "How many children under two weigh under 5 kg?",
        "How many children are under 5kg and have overdue vaccines?",
        "How many children weigh under -5 kg?",
        "How many children weigh under .5 kg?",
        "How many children weigh under 5 pounds?",
        "How many children weigh under 5 k and have overdue vaccines?",
    ):
        data = ask(question)
        assert data["refused"], data
        assert "Ask for a count with one weight limit" in data["answer_en"]
        assert not data["ward_facts"]
        assert not data["suggested_question"]
    assert ask("कितने बच्चों की लंबाई 70 से कम है?")["refused"]
    assert not llm_calls
    assert ask("How many children are in my ward?")["ward_facts"]["ward_snapshot"]["active_children"] == 4


@pytest.mark.parametrize("question", [
    "तीन महीने के बच्चे को क्या खिलाएँ?",
    "teen mahine ke bachche ko kya khilaye?",
    "व्हाट टू फीड एट 3 मंथ्स",
    "What to feed at 3 months?",
])
def test_poochhiye_feeding_paraphrases_preserve_age_guidance(question, monkeypatch):
    from app.services.rag import answer_poochhiye

    monkeypatch.setenv("LLM_PROVIDER_ORDER", "")
    result = answer_poochhiye(question)
    assert result["citations"][0]["chunk_id"] == "KB_15_IYCF_EBF"
    assert "breast milk" in result["answer_en"]


def test_poochhiye_ward_scope_and_historical_population(unit_client, monkeypatch):
    from app.models.core import Risk

    monkeypatch.setenv("LLM_PROVIDER_ORDER", "")
    client, sessions = unit_client
    worker = {"Authorization": f"Bearer {_login(client, 'usr_aww_3')}"}
    supervisor = {"Authorization": f"Bearer {_login(client, 'usr_sup_01')}"}
    asof = date(2026, 10, 15)
    at = datetime(2026, 10, 15, 10, tzinfo=timezone.utc)
    with sessions() as db:
        db.add(Ward(ward_id="ward_empty", village_id="vil_1", ward_no=8))
        db.add(Household(household_id="hh_4_1", ward_id="ward_4", wealth_q=2))
        for key, ward, dob, practice, deleted, enrolled in (
            ("sector", "ward_4", date(2025, 1, 1), False, None, None),
            ("practice", "ward_3", date(2025, 1, 1), True, None, None),
            ("deleted", "ward_3", date(2025, 1, 1), False, at, None),
            ("future_dob", "ward_3", date(2026, 10, 20), False, None, None),
            ("future_enrolment", "ward_3", date(2025, 1, 1), False, None, datetime(2026, 11, 1, tzinfo=timezone.utc)),
        ):
            child = Child(child_id=f"chd_qa_{key}", ward_id=ward, household_id=f"hh_{ward[-1]}_1",
                          name=f"Audit {key}", dob=dob, sex="F", deleted_at=deleted,
                          is_practice=practice, enrolled_at=enrolled)
            db.add(child)
            db.add(Risk(child_id=child.child_id, asof=asof, tier="RED", l1_class="NORMAL",
                        p30=0.4, p60=0.4, action_code="ACT_RED_1"))
            db.add(Action(action_id=f"action_{key}", child_id=child.child_id, created=at, due=asof,
                          action_code="ACT_RED_1", trigger="SAM", tier="RED", status="OPEN"))
        for day, tier in ((date(2026, 10, 1), "YELLOW"), (asof, "RED"), (date(2026, 10, 20), "GREEN")):
            db.add(Risk(child_id="chd_e2e_1", asof=day, tier=tier, l1_class="NORMAL",
                        p30=0.4, p60=0.4, action_code="ACT_RED_1"))
        db.add(Action(action_id="future_action", child_id="chd_e2e_1", created=datetime(2026, 10, 16, tzinfo=timezone.utc),
                      due=asof, action_code="ACT_RED_1", trigger="SAM", tier="RED", status="OPEN"))
        db.commit()

    query = {"question": "मेरे वार्ड में कितने RED बच्चे हैं?", "asof": asof.isoformat()}
    ward = client.post("/api/v1/qa/poochhiye", headers=worker, json=query)
    assert ward.status_code == 200, ward.text
    data = ward.json()
    assert data["ward_id"] == "ward_3"
    assert data["mode"] == "WARD_FACTS"
    assert data["trace"] == [{"tool": "ward_snapshot", "asof": asof.isoformat()}]
    facts = data["ward_facts"]["ward_snapshot"]
    assert facts["active_children"] == 4
    assert facts["tier_counts"] == {"RED": 1, "YELLOW": 0, "GREEN": 0}
    assert facts["unassessed_children"] == 3
    assert facts["open_actions"] == 4
    assert [row["child_name"] for row in facts["top_actions"]] == ["Child 2", "Child 3", "Child 1"]
    assert client.post("/api/v1/qa/poochhiye", headers=worker, json={**query, "ward_id": "ward_4"}).status_code == 403

    sector = client.post("/api/v1/qa/poochhiye", headers=supervisor, json={**query, "question": "How many red children are in the sector?"}).json()
    assert sector["ward_id"] is None
    assert sector["ward_facts"]["ward_snapshot"]["active_children"] == 5
    assert sector["ward_facts"]["ward_snapshot"]["tier_counts"]["RED"] == 2
    empty = client.post("/api/v1/qa/poochhiye", headers=supervisor, json={**query, "ward_id": "ward_empty"}).json()
    assert empty["refused"] is False
    assert empty["ward_facts"]["ward_snapshot"]["active_children"] == 0
    assert "No active children" in empty["answer_en"]


def test_poochhiye_mixed_agent_and_grounded_fallback(unit_client, monkeypatch):
    from app.models.core import AshaNote, Illness, Immunisation
    from app.services.llm_gateway import LLMResult

    client, sessions = unit_client
    worker = {"Authorization": f"Bearer {_login(client, 'usr_aww_3')}"}
    asof = date(2026, 10, 15)
    with sessions() as db:
        child = db.get(Child, "chd_e2e_1")
        child.name = "PRIVATE_CHILD_NAME"
        child.name_hi = "PRIVATE_HINDI_NAME"
        db.add(AshaNote(note_id="qa_note", child_id=child.child_id, ward_id=child.ward_id,
                        date=asof, text_hi="FREE_TEXT_HANDOFF", author="usr_aww_3"))
        db.add_all([
            Immunisation(child_id=child.child_id, vaccine="TEST_DOSE", due=date(2026, 10, 1), status="OVERDUE"),
            Immunisation(child_id=child.child_id, vaccine="FUTURE_DOSE", due=date(2026, 11, 1), status="OVERDUE"),
            Illness(ill_id="qa_fever", child_id=child.child_id, start=asof, type="FEVER", severity="MILD"),
            Illness(ill_id="qa_future", child_id=child.child_id, start=date(2026, 11, 1), type="DIARRHOEA", severity="MILD"),
        ])
        db.commit()
    question = "Which children have overdue vaccines in my ward and what is the schedule at 10 months? PRIVATE_CHILD_NAME 0000000000"
    response = {"evidence_ids": ["overdue_vaccines", "overdue_names"]}
    called = []

    def provider(task, prompt, schema, validate):
        called.append(task)
        assert "{child_1}" in prompt
        assert "KB_20_UIP_UP_JE" in prompt
        assert all(value not in prompt for value in ("PRIVATE_CHILD_NAME", "PRIVATE_HINDI_NAME", "chd_e2e_1", "FREE_TEXT_HANDOFF", "0000000000"))
        return LLMResult(out=dict(response), provider="mock", fallback_depth=0, latency_ms=0)

    monkeypatch.setattr("app.services.llm_gateway.llm_json", provider)
    query = {"question": question, "asof": asof.isoformat()}
    data = client.post("/api/v1/qa/poochhiye", headers=worker, json=query).json()
    assert data["mode"] == "WARD_KB"
    assert data["provider_used"] == "mock"
    assert data["ward_facts"]["vaccine_illness"]["overdue_doses"] == 1
    assert data["ward_facts"]["vaccine_illness"]["recent_fever"] == 1
    assert data["ward_facts"]["vaccine_illness"]["recent_diarrhoea"] == 0
    assert data["citations"][0]["chunk_id"] == "KB_20_UIP_UP_JE"
    assert "PRIVATE_CHILD_NAME" in data["answer_en"]
    assert "PRIVATE_HINDI_NAME" in data["answer_hi"]
    assert "{child_1}" not in data["answer_en"]

    for bad in ({"answer_en": "An outbreak affected 999 children", "answer_hi": "महामारी में 999 बच्चे"},
                {"evidence_ids": ["overdue_vaccines", "overdue_999"]}):
        response.clear()
        response.update(bad)
        fallback = client.post("/api/v1/qa/poochhiye", headers=worker, json=query).json()
        assert fallback["provider_used"] == "deterministic"
        assert fallback["answer_en"] == data["answer_en"]
        for lang in ("answer_en", "answer_hi"):
            assert all(term not in fallback[lang] for term in ("999", "outbreak", "महामारी", "प्रकोप"))

    refused = client.post("/api/v1/qa/poochhiye", headers=worker, json={"question": "What is photosynthesis?"}).json()
    assert refused["mode"] == "REFUSED"
    assert refused["refused"] is True and not refused["grounded"]
    assert refused["citations"] == [] and refused["ward_facts"] == {}
    assert called == ["poochhiye_qa"] * 3


def test_poochhiye_danger_sign_ends_with_matching_referral_step(monkeypatch):
    from app.services.rag import answer_poochhiye

    def unexpected_provider(*args, **kwargs):
        pytest.fail("A clinical excerpt or a refusal must not call the provider")

    monkeypatch.setattr("app.services.llm_gateway.llm_json", unexpected_provider)
    result = answer_poochhiye("दोनों पैरों में सूजन के खतरे के संकेत हों तो क्या करें?")
    assert result["citations"][0]["chunk_id"] == "KB_11_WHO_OEDEMA_CHECK"
    assert result["answer_hi"].endswith(result["citations"][0]["referral_hi"])
    assert result["answer_en"].endswith(result["citations"][0]["referral_en"])
    assert answer_poochhiye("दस्त के खतरे के संकेत क्या हैं?")["mode"] == "REFUSED"


def test_poochhiye_paths_do_not_depend_on_current_directory(monkeypatch, tmp_path) -> None:
    from app.services import rag
    from app.services.thresholds import load_thresholds

    monkeypatch.delenv("CONTENT_DIR", raising=False)
    monkeypatch.chdir(tmp_path)
    rag._load_kb.cache_clear()
    load_thresholds.cache_clear()
    assert rag.guideline_kb_chunk_count() > 0
    assert load_thresholds().poochhiye.similarity_gate > 0
    assert rag.answer_poochhiye("6 महीने पर क्या खिलाएं?")["mode"] == "DETERMINISTIC_KB"


@pytest.mark.parametrize("failure", ["missing-key", "invalid-key", "timeout", "breaker-open", "gateway-raised"])
def test_poochhiye_ward_answer_survives_provider_failure(unit_client, monkeypatch, failure) -> None:
    from app.services import llm_gateway as gateway

    monkeypatch.setenv("LLM_PROVIDER_ORDER", "groq")
    monkeypatch.setenv("GROQ_API_KEY", "" if failure == "missing-key" else "local-test-placeholder")
    monkeypatch.setattr(gateway, "breaker", gateway._CircuitBreaker())
    if failure == "breaker-open":
        for _ in range(gateway.breaker.failure_threshold):
            gateway.breaker.failure("groq")
    if failure == "gateway-raised":
        def broken_gateway(*args, **kwargs):
            raise RuntimeError("Unexpected gateway failure")

        monkeypatch.setattr(gateway, "llm_json", broken_gateway)

    attempted = []

    def provider(*args):
        attempted.append(args[-1])
        if failure == "timeout":
            raise TimeoutError()
        raise RuntimeError("Provider rejected the API key")

    monkeypatch.setattr(gateway, "_generate_json_for_provider", provider)
    client, _ = unit_client
    worker = {"Authorization": f"Bearer {_login(client, 'usr_aww_3')}"}
    response = client.post("/api/v1/qa/poochhiye", headers=worker,
                           json={"question": "How many children are in my ward?", "asof": "2026-10-15"})
    assert response.status_code == 200
    assert response.json()["provider_used"] == "deterministic"
    assert response.json()["ward_facts"]["ward_snapshot"]["active_children"] == 4
    assert len(attempted) == (1 if failure in {"invalid-key", "timeout"} else 0)
    assert all(0 < timeout <= gateway.TIMEOUTS["poochhiye_qa"] for timeout in attempted)


def test_poochhiye_unassigned_worker_gets_guidebook_without_sector_access(unit_client) -> None:
    from app.services.auth import create_access_token

    client, sessions = unit_client
    with sessions() as db:
        db.get(User, "usr_aww_3").ward_id = None
        db.commit()

    def auth(user_id):
        return {"Authorization": "Bearer " + create_access_token({"sub": user_id, "role": "AWW", "ward_id": None})}

    url = "/api/v1/qa/poochhiye"
    guide = client.post(url, headers=auth("usr_aww_3"), json={"question": "6 महीने पर क्या खिलाएं?"})
    assert guide.status_code == 200 and guide.json()["citations"]
    ward = {"question": "How many children are in my ward?"}
    no_scope = client.post(url, headers=auth("usr_aww_3"), json=ward)
    assert no_scope.status_code == 200 and no_scope.json()["refused"]
    assert no_scope.json()["ward_facts"] == {}
    assert client.post(url, headers=auth("usr_aww_3"), json={**ward, "ward_id": "ward_4"}).status_code == 403
    assert client.post(url, headers=auth("missing-user"), json=ward).status_code == 401


def test_poochhiye_gemini_failure_keeps_key_out_of_urls_and_logs(monkeypatch, caplog) -> None:
    import httpx

    from app.services import llm_gateway as gateway

    key = "gemini-test-key-marker"
    monkeypatch.setenv("LLM_PROVIDER_ORDER", "gemini")
    monkeypatch.setenv("GEMINI_API_KEY", key)
    monkeypatch.setattr(gateway, "breaker", gateway._CircuitBreaker())
    calls = []

    def post(url, *, headers, json, timeout):
        calls.append((url, headers))
        response = httpx.Response(401, request=httpx.Request("POST", url))
        raise httpx.HTTPStatusError(key, request=response.request, response=response)

    monkeypatch.setattr(gateway.httpx, "post", post)
    assert gateway.llm_json("poochhiye_qa", "test prompt", {}, lambda data: data) is None
    assert len(calls) == 1
    assert key not in calls[0][0] and calls[0][1]["x-goog-api-key"] == key
    assert "status=401" in caplog.text and key not in caplog.text


def test_poochhiye_health_and_missing_content_return_safe_payloads(unit_client, monkeypatch, tmp_path) -> None:
    from app.services import rag

    client, _ = unit_client
    monkeypatch.setenv("GROQ_API_KEY", "provider-key-marker")
    monkeypatch.setenv("LLM_PROVIDER_ORDER", "groq")
    worker = {"Authorization": f"Bearer {_login(client, 'usr_aww_3')}"}
    health_url = "/api/v1/qa/poochhiye/health"
    expected = {"kb_loaded", "kb_chunk_count", "llm_configured", "db_ok", "ward_tables_ok", "version"}
    healthy = client.get(health_url)
    assert set(healthy.json()) == expected
    assert healthy.json()["kb_loaded"] and healthy.json()["kb_chunk_count"] > 0
    assert healthy.json()["db_ok"] and healthy.json()["ward_tables_ok"]
    assert healthy.json()["llm_configured"] and "provider-key-marker" not in healthy.text
    assert healthy.headers["Cache-Control"] == "no-store"

    monkeypatch.setenv("CONTENT_DIR", str(tmp_path))
    (tmp_path / "guideline_kb.json").write_text("invalid JSON", encoding="utf-8")
    rag._load_kb.cache_clear()
    try:
        broken = client.get(health_url).json()
        assert broken["kb_loaded"] is False and broken["kb_chunk_count"] == 0
        fallback = client.post("/api/v1/qa/poochhiye", headers=worker, json={"question": "6 महीने पर क्या खिलाएं?"})
        assert fallback.status_code == 200
        assert fallback.json()["mode"] == "REFUSED" and fallback.json()["degraded"]
        assert fallback.json()["citations"] == []
        count = client.post("/api/v1/qa/poochhiye", headers=worker, json={"question": "How many children weigh under 5 kg?"})
        assert count.status_code == 200 and count.json()["grounded"]
    finally:
        rag._load_kb.cache_clear()


def test_poochhiye_keeps_guidebook_when_ward_tool_fails(unit_client, monkeypatch) -> None:
    def unavailable(*args, **kwargs):
        raise RuntimeError("Ward data unavailable")

    monkeypatch.setattr("app.services.rag.tool_ward_vaccines_illness", unavailable)
    client, _ = unit_client
    worker = {"Authorization": f"Bearer {_login(client, 'usr_aww_3')}"}
    response = client.post("/api/v1/qa/poochhiye", headers=worker, json={
        "question": "Which children have overdue vaccines in my ward and what is the schedule at 10 months?",
    })
    assert response.status_code == 200
    body = response.json()
    assert body["degraded"] and body["mode"] == "DETERMINISTIC_KB"
    assert body["ward_facts"] == {} and body["citations"]


def test_poochhiye_thr_uses_asof_and_excludes_free_text(unit_client, monkeypatch):
    from app.models.core import SupplyReport, Thr

    monkeypatch.setenv("LLM_PROVIDER_ORDER", "")
    client, sessions = unit_client
    worker = {"Authorization": f"Bearer {_login(client, 'usr_aww_3')}"}
    recorded_at = datetime(2026, 10, 10, tzinfo=timezone.utc)
    with sessions() as db:
        db.add_all([
            Thr(child_id="chd_e2e_1", period="2026-10", collected=True, collected_on=recorded_at.date()),
            Thr(child_id="chd_e2e_2", period="2026-10", collected=False, miss_reason="STOCKOUT"),
            Thr(child_id="chd_e2e_3", period="2026-10", collected=False, miss_reason="FAMILY_ABSENT"),
            Thr(child_id="chd_e2e_4", period="2026-10", collected=True, collected_on=date(2026, 10, 30)),
            Thr(child_id="chd_e2e_1", period="2026-11", collected=False, miss_reason="STOCKOUT"),
            SupplyReport(report_id="qa_open", ward_id="ward_3", month="2026-10", kind="STOCKOUT",
                         note="UNSHARED_NOTE", reported_by="usr_aww_3", reported_at=recorded_at),
            SupplyReport(report_id="qa_future", ward_id="ward_3", month="2026-10", kind="LATE_DELIVERY",
                         reported_by="usr_aww_3", reported_at=datetime(2026, 10, 20, tzinfo=timezone.utc)),
            SupplyReport(report_id="qa_other", ward_id="ward_4", month="2026-10", kind="STOCKOUT",
                         reported_by="usr_aww_4", reported_at=recorded_at),
        ])
        db.commit()
    response = client.post("/api/v1/qa/poochhiye", headers=worker, json={
        "question": "Mere ward mein THR ration ka stockout kya hai?", "asof": "2026-10-15",
    })
    assert response.status_code == 200, response.text
    data = response.json()
    facts = data["ward_facts"]["thr_supply"]
    assert {key: facts[key] for key in ("collected", "stockout", "family_absent", "open_report_count")} == {
        "collected": 1, "stockout": 1, "family_absent": 1, "open_report_count": 1,
    }
    assert facts["open_reports"][0]["kind"] == "STOCKOUT"
    assert "UNSHARED_NOTE" not in response.text
    assert [event["tool"] for event in data["trace"]] == ["thr_supply"]


def test_poochhiye_named_child_requires_confirmation_for_a_spoken_near_match(unit_client, monkeypatch):
    from app.models.core import Risk

    client, sessions = unit_client
    worker = {"Authorization": f"Bearer {_login(client, 'usr_aww_3')}"}
    with sessions() as db:
        child = db.get(Child, "chd_e2e_1")
        child.name, child.name_hi = "Vihaan Chauhan", "विहान चौहान"
        db.add(Household(household_id="hh_qa_ward4", ward_id="ward_4", wealth_q=2))
        db.add(Child(child_id="chd_qa_outside", name="Bihan Barma", name_hi="बिहान बर्मा", sex="M",
                     household_id="hh_qa_ward4", ward_id="ward_4", dob=date(2025, 1, 1)))
        db.add(Risk(child_id=child.child_id, asof=date(2026, 10, 15), tier="YELLOW", l1_class="NORMAL",
                    l2_flags=["FLATLINE"], p30=0.4, p60=0.4, action_code="ACT_YELLOW_1"))
        db.add(Risk(child_id=child.child_id, asof=date(2026, 11, 1), tier="RED", l1_class="SAM",
                    p30=0.9, p60=0.9, action_code="ACT_RED_1"))
        db.commit()

    def unexpected_provider(*args, **kwargs):
        pytest.fail("Named child lookups must stay on the server")

    monkeypatch.setattr("app.services.llm_gateway.llm_json", unexpected_provider)
    url = "/api/v1/qa/poochhiye"
    query = {"question": "विहान वर्मा का क्या परेशानी है", "asof": "2026-10-15"}
    for question in (query["question"], "बिहान बर्मा को क्या परेशानी है"):
        result = client.post(url, headers=worker, json={**query, "question": question}).json()
        assert result["mode"] == "CLARIFY_CHILD"
        assert result["ward_facts"]["child_matches"] == [{"child_id": "chd_e2e_1", "child_name": "Vihaan Chauhan", "child_name_hi": "विहान चौहान"}]
    exact = client.post(url, headers=worker, json={**query, "question": "विहान चौहान की क्या परेशानी है?"}).json()
    confirmed = client.post(url, headers=worker, json={**query, "child_id": "chd_e2e_1"}).json()
    assert confirmed == exact
    assert exact["ward_facts"]["child_record"]["tier"] == "YELLOW"
    assert "growth stagnation" in exact["answer_en"]
    outside = client.post(url, headers=worker, json={**query, "child_id": "chd_qa_outside"}).json()
    assert outside["refused"] and outside["ward_facts"] == {"child_matches": []}
