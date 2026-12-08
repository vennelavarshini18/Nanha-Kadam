"""Tests for Task 2: Action closure loop, worker impact, and RED auto-escalation."""

from __future__ import annotations

from datetime import date, datetime, timedelta, timezone
import uuid

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.db.base import Base
import app.models  # noqa: F401
from app.main import app as fastapi_app
from app.models.core import Action, Alert, Child, Household, Measurement, MeasurementAudit, Risk, User, Ward
from app.models.derived import WorkerImpactMonthly
from app.services.auth import get_db


@pytest.fixture()
def db_client():
    engine = create_engine(
        "sqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    TestingSessionLocal = sessionmaker(bind=engine, autoflush=False, autocommit=False)
    Base.metadata.create_all(bind=engine)

    with TestingSessionLocal() as db:
        db.add_all(
            [
                Ward(ward_id="ward_3", village_id="vil_1", ward_no=3, name="Ward 3", is_hero=True, aww_user_id="usr_aww_3"),
                Ward(ward_id="ward_4", village_id="vil_1", ward_no=4, name="Ward 4", is_hero=False, aww_user_id="usr_aww_4"),
                User(user_id="usr_aww_3", role="AWW", ward_id="ward_3", name="AWW 3", training_status="COMPLETED", badge_on=True),
                User(user_id="usr_aww_4", role="AWW", ward_id="ward_4", name="AWW 4", training_status="COMPLETED", badge_on=True),
                User(user_id="usr_sup_01", role="MUKHYA_SEVIKA", ward_id=None, name="Mukhya Sevika", training_status="COMPLETED", badge_on=True),
                Household(household_id="hh_3_1", ward_id="ward_3", wealth_q=2, migrant_flag=False),
                Child(
                    child_id="chd_test_1",
                    household_id="hh_3_1",
                    ward_id="ward_3",
                    name="Aarav",
                    dob=date(2025, 8, 15),
                    sex="M",
                    lbw=False,
                    is_scripted=False,
                    is_practice=False,
                    client_uuid=str(uuid.uuid4()),
                    updated_at=datetime.now(timezone.utc),
                    version=1,
                ),
                Child(
                    child_id="chd_test_2",
                    household_id="hh_3_1",
                    ward_id="ward_3",
                    name="Meera",
                    dob=date(2025, 8, 15),
                    sex="F",
                    lbw=False,
                    is_scripted=False,
                    is_practice=False,
                    client_uuid=str(uuid.uuid4()),
                    updated_at=datetime.now(timezone.utc),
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


def test_action_done_endpoint_rbac_and_on_time_impact(db_client) -> None:
    client, SessionLocal = db_client
    today = datetime.now(timezone.utc).date()

    with SessionLocal() as db:
        db.add(
            Action(
                action_id="act_done_1",
                child_id="chd_test_1",
                created=datetime.now(timezone.utc),
                trigger="MAM_0_3Y",
                tier="YELLOW",
                action_code="ACT_6_24M_YELLOW_COUNSEL",
                due=today + timedelta(days=3),
                status="OPEN",
                client_uuid=str(uuid.uuid4()),
                updated_at=datetime.now(timezone.utc),
                version=1,
            )
        )
        db.commit()

    aww4_headers = {"Authorization": f"Bearer {_login(client, 'usr_aww_4')}"}
    r_forbid = client.post("/api/v1/action/act_done_1/done", headers=aww4_headers)
    assert r_forbid.status_code == 403

    aww3_headers = {"Authorization": f"Bearer {_login(client, 'usr_aww_3')}"}
    r_missing = client.post("/api/v1/action/act_nonexistent/done", headers=aww3_headers)
    assert r_missing.status_code == 404

    r_ok = client.post("/api/v1/action/act_done_1/done", headers=aww3_headers)
    assert r_ok.status_code == 200, r_ok.text
    data = r_ok.json()
    assert data["status"] == "DONE"
    assert data["resolved_at"] is not None
    assert data["version"] == 2

    # Idempotent second call does not double-increment on_time_actions
    r_ok2 = client.post("/api/v1/action/act_done_1/done", headers=aww3_headers)
    assert r_ok2.status_code == 200

    month_str = f"{today.year:04d}-{today.month:02d}"
    with SessionLocal() as db:
        impact = db.get(WorkerImpactMonthly, ("usr_aww_3", month_str))
        assert impact is not None
        assert impact.on_time_actions == 1


def test_offline_action_completion_preserves_override_and_awards_credit_once(db_client):
    client, sessions = db_client
    headers = {"Authorization": f"Bearer {_login(client, 'usr_aww_3')}"}
    completed = datetime(2026, 10, 15, 10, tzinfo=timezone.utc)
    records = []
    with sessions() as db:
        for suffix, child_id in (("done", "chd_test_1"), ("override", "chd_test_2")):
            row = Action(
                action_id=f"act_offline_{suffix}", child_id=child_id, tier="YELLOW",
                created=completed - timedelta(days=1), trigger="MAM", action_code="ACT_YELLOW_COUNSEL",
                due=completed.date(), status="OPEN", client_uuid=str(uuid.uuid4()),
            )
            db.add(row)
            records.append({
                "table": "actions", "client_uuid": row.client_uuid, "version": 2,
                "updated_at": completed.isoformat(),
                "payload": {"action_id": row.action_id, "child_id": child_id, "status": "DONE"},
            })
        db.commit()

    cursor = client.get("/api/v1/sync/pull", headers=headers).json()["server_ts"]
    records[1]["payload"].update(
        override_not_applicable=True, override_reason="CONTEXT_NOT_APPLICABLE",
        override_note="Already addressed during the visit", override_by="usr_aww_4",
    )
    for _ in range(2):
        response = client.post(
            "/api/v1/sync/push", headers=headers, json={"device_id": "offline-worker", "records": records},
        )
        assert response.status_code == 200, response.text
        assert response.json()["accepted"] == 2

    after = client.get("/api/v1/sync/pull", headers=headers, params={"since": cursor})
    assert after.status_code == 200, after.text
    actions = {record["payload"]["action_id"]: record["payload"] for record in after.json()["records"]
               if record["table"] == "actions"}
    assert actions["act_offline_done"]["resolved_at"] == completed.replace(tzinfo=None).isoformat()
    override = actions["act_offline_override"]
    assert override["status"] == "DONE"
    assert override["override_reason"] == "CONTEXT_NOT_APPLICABLE"
    assert override["override_note"] == "Already addressed during the visit"
    assert override["override_by"] == "usr_aww_3"
    assert override["override_at"] == override["resolved_at"]
    with sessions() as db:
        assert db.get(WorkerImpactMonthly, ("usr_aww_3", "2026-10")).on_time_actions == 1


@pytest.mark.parametrize(
    ("method", "path"),
    [("GET", "/api/v1/actions"), ("POST", "/api/v1/actions/escalate")],
)
def test_worker_escalation_only_writes_to_the_assigned_ward(db_client, method, path):
    client, sessions = db_client
    review_day = date(2026, 10, 15)
    with sessions() as db:
        db.add(Household(household_id="hh_4_escalate", ward_id="ward_4", wealth_q=2))
        db.add(Child(
            child_id="chd_4_escalate", household_id="hh_4_escalate", ward_id="ward_4",
            dob=date(2025, 8, 15), sex="F",
        ))
        for index, child_id in enumerate(("chd_test_1", "chd_4_escalate"), 3):
            db.add(Action(
                action_id=f"act_ward_{index}", child_id=child_id, tier="RED", trigger="SAM_MUAC",
                action_code="ACT_RED_NRC", created=datetime(2026, 10, 12, tzinfo=timezone.utc),
                due=review_day - timedelta(days=1),
            ))
        db.commit()
    worker = {"Authorization": f"Bearer {_login(client, 'usr_aww_3')}"}
    result = client.request(method, path, headers=worker, params={"asof": review_day.isoformat()})
    assert result.status_code == 200, result.text
    with sessions() as db:
        assert db.get(Action, "act_ward_3").status == "ESCALATED"
        assert db.get(Action, "act_ward_4").status == "OPEN"
    pull = client.get("/api/v1/sync/pull", headers=worker)
    assert {"act_ward_3"} == {
        row["payload"]["action_id"] for row in pull.json()["records"] if row["table"] == "actions"
    }


def test_sync_measurements_score_once_and_audit_idempotently(db_client, monkeypatch) -> None:
    from app.api.v1 import router

    client, sessions = db_client
    headers = {"Authorization": f"Bearer {_login(client, 'usr_aww_3')}"}
    monkeypatch.setenv("FEATURE_VACCINES", "false")
    original = router.evaluate_child_risk
    evaluations = []

    def count_evaluation(db, child_id, asof, persist, **kwargs):
        evaluations.append((child_id, asof))
        return original(db, child_id, asof, persist=persist, **kwargs)

    monkeypatch.setattr(router, "evaluate_child_risk", count_evaluation)
    records = [
        {
            "table": "measurements",
            "client_uuid": str(uuid.uuid4()),
            "updated_at": f"2026-10-{day}T09:00:00Z",
            "payload": {
                "meas_id": f"meas_outbox_{day}", "child_id": "chd_test_1", "ward_id": "ward_3",
                "date": f"2026-10-{day}", "measured_at": f"2026-10-{day}T09:00:00Z",
                "age_days": 420, "weight_kg": 8.1, "len_ht_cm": 76.0, "muac_cm": 12.1,
                "meas_type": "LENGTH", "l1_class": "NORMAL", "entry_method": "VOICE",
            },
        }
        for day in (10, 11)
    ]
    for _ in range(2):
        result = client.post("/api/v1/sync/push", headers=headers, json={"device_id": "test", "records": records})
        assert result.status_code == 200, result.text
        assert result.json()["accepted"] == 2
        assert result.json()["conflicts"] == []

    asof = date(2026, 10, 11)
    assert evaluations == [("chd_test_1", asof)]
    with sessions() as db:
        assert db.get(Risk, ("chd_test_1", asof)).tier == "YELLOW"
        assert db.get(Measurement, "meas_outbox_11").l1_class == "MAM"
        audits = db.query(MeasurementAudit).all()
        assert {audit.meas_id for audit in audits} == {"meas_outbox_10", "meas_outbox_11"}
        assert all(audit.entry_method == "VOICE" for audit in audits)


@pytest.mark.parametrize("status", ["OPEN", "DONE"])
def test_sync_preserves_red_followup_until_a_lower_tier_is_confirmed(db_client, monkeypatch, status):
    client, sessions = db_client
    headers = {"Authorization": f"Bearer {_login(client, 'usr_aww_3')}"}
    monkeypatch.setenv("FEATURE_VACCINES", "false")
    uid = str(uuid.uuid4())
    day = date(2026, 10, 15)
    with sessions() as db:
        db.add(Action(
            action_id="act_red_repeat", child_id="chd_test_1", tier="RED", status=status,
            created=datetime(2026, 10, 15, 7, tzinfo=timezone.utc), trigger="SAM_MUAC",
            action_code="ACT_6_24M_RED_SAM_MUAC", due=day, client_uuid=uid,
        ))
        db.commit()

    def reading(meas_id, hour, weight, muac, measured_day=day):
        timestamp = f"{measured_day.isoformat()}T{hour}:00:00Z"
        return {
            "table": "measurements", "client_uuid": str(uuid.uuid4()), "updated_at": timestamp,
            "payload": {
                "meas_id": meas_id, "child_id": "chd_test_1", "ward_id": "ward_3",
                "date": measured_day.isoformat(), "measured_at": timestamp, "age_days": 426,
                "weight_kg": weight, "len_ht_cm": 76.0, "muac_cm": muac, "meas_type": "LENGTH",
                "oedema": False,
            },
        }

    red = reading("meas_repeat_still_red", "08", 7.8, 11.0)
    legacy_closure = {
        "table": "actions", "client_uuid": uid, "updated_at": red["updated_at"], "version": 2,
        "payload": {
            "action_id": "act_red_repeat", "child_id": "chd_test_1", "status": "RE_MEASURED",
            "resolved_at": red["updated_at"],
        },
    }
    result = client.post("/api/v1/sync/push", headers=headers, json={
        "device_id": "test", "records": [legacy_closure, red],
    })
    assert result.status_code == 200
    assert result.json()["accepted"] == 2
    assert result.json()["conflicts"] == []
    with sessions() as db:
        action = db.get(Action, "act_red_repeat")
        assert db.get(Risk, ("chd_test_1", day)).tier == "RED"
        assert action.status == status
        assert action.resolved_at is None
        assert action.version > legacy_closure["version"]

    improved = reading("meas_repeat_improved", "09", 9.0, 13.5)
    result = client.post("/api/v1/sync/push", headers=headers, json={
        "device_id": "test", "records": [improved],
    })
    assert result.status_code == 200
    assert result.json()["accepted"] == 1
    with sessions() as db:
        assert db.get(Risk, ("chd_test_1", day)).tier == "RED"
        assert db.get(Action, "act_red_repeat").status == status

    confirmed_day = day + timedelta(days=14)
    confirmed = reading("meas_repeat_confirmed", "09", 9.2, 13.5, confirmed_day)
    result = client.post("/api/v1/sync/push", headers=headers, json={
        "device_id": "test", "records": [confirmed],
    })
    assert result.status_code == 200, result.text
    assert result.json()["accepted"] == 1
    with sessions() as db:
        action = db.get(Action, "act_red_repeat")
        risk = db.get(Risk, ("chd_test_1", confirmed_day))
        assert risk.tier == "YELLOW"
        assert risk.tier_transition == "STEP_DOWN"
        assert action.status == "RE_MEASURED"
        assert action.resolved_at is not None


def test_remeasurement_auto_closes_action_and_increments_yellow_to_green(db_client, monkeypatch) -> None:
    client, SessionLocal = db_client
    aww3_headers = {"Authorization": f"Bearer {_login(client, 'usr_aww_3')}"}
    monkeypatch.setenv("FEATURE_VACCINES", "false")
    monkeypatch.setenv("FEATURE_KALMAN_GROWTH", "false")

    # 1. A MAM measurement with no separate overdue-vaccine alert.
    r1 = client.post(
        "/api/v1/measurements",
        headers=aww3_headers,
        json={
            "meas_id": "meas_y2g_1",
            "child_id": "chd_test_1",
            "date": "2026-10-10",
            "age_days": 420,
            "weight_kg": 8.0,
            "len_ht_cm": 76.0,
            "meas_type": "LENGTH",
            "muac_cm": 12.1,
            "oedema": False,
        },
    )
    assert r1.status_code == 201, r1.text

    with SessionLocal() as db:
        open_acts = db.query(Action).filter(Action.child_id == "chd_test_1", Action.status == "OPEN").all()
        assert len(open_acts) == 1
        assert open_acts[0].tier == "YELLOW"
        initial_action_id = open_acts[0].action_id

    # 2. Re-measure still YELLOW -> keeps existing OPEN action open, no duplicate
    r2 = client.post(
        "/api/v1/measurements",
        headers=aww3_headers,
        json={
            "meas_id": "meas_y2g_2",
            "child_id": "chd_test_1",
            "date": "2026-10-14",
            "age_days": 424,
            "weight_kg": 8.2,
            "len_ht_cm": 76.2,
            "meas_type": "LENGTH",
            "muac_cm": 12.2,
            "oedema": False,
        },
    )
    assert r2.status_code == 201, r2.text

    with SessionLocal() as db:
        open_acts = db.query(Action).filter(Action.child_id == "chd_test_1", Action.status == "OPEN").all()
        assert len(open_acts) == 1
        assert open_acts[0].action_id == initial_action_id

    # One improved reading still needs confirmation.
    r3 = client.post(
        "/api/v1/measurements",
        headers=aww3_headers,
        json={
            "meas_id": "meas_y2g_3",
            "child_id": "chd_test_1",
            "date": "2026-10-17",
            "age_days": 427,
            "weight_kg": 9.8,
            "len_ht_cm": 76.5,
            "meas_type": "LENGTH",
            "muac_cm": 13.8,
            "oedema": False,
        },
    )
    assert r3.status_code == 201, r3.text
    with SessionLocal() as db:
        assert db.get(Risk, ("chd_test_1", date(2026, 10, 17))).tier == "YELLOW"
        assert db.get(Action, initial_action_id).status == "OPEN"
    held = client.post("/api/v1/risk/evaluate", headers=aww3_headers,
                       json={"child_id": "chd_test_1", "asof": "2026-10-17"})
    assert held.status_code == 200, held.text
    assert held.json()["risk"]["tierTransition"] == "HELD_RECOVERY"
    assert held.json()["risk"]["recoveryGateReason"]["hi"]

    confirmed = client.post(
        "/api/v1/measurements",
        headers=aww3_headers,
        json={
            "meas_id": "meas_y2g_4", "child_id": "chd_test_1", "date": "2026-11-07",
            "age_days": 448, "weight_kg": 10.0, "len_ht_cm": 76.5, "meas_type": "LENGTH",
            "muac_cm": 13.8, "oedema": False,
        },
    )
    assert confirmed.status_code == 201, confirmed.text

    with SessionLocal() as db:
        act = db.get(Action, initial_action_id)
        assert act is not None
        assert act.status == "RE_MEASURED"
        assert act.resolved_at is not None

        assert db.get(Risk, ("chd_test_1", date(2026, 11, 7))).tier_transition == "RECOVERED"
        impact = db.get(WorkerImpactMonthly, ("usr_aww_3", "2026-11"))
        assert impact is not None
        assert impact.yellow_to_green == 1
        assert impact.on_time_actions == 0


def test_overdue_red_action_escalates_to_mukhya_sevika(db_client) -> None:
    client, SessionLocal = db_client
    today = date(2026, 10, 20)

    with SessionLocal() as db:
        db.add_all(
            [
                Action(
                    action_id="act_red_overdue",
                    child_id="chd_test_2",
                    created=datetime(2026, 10, 14, tzinfo=timezone.utc),
                    trigger="SAM",
                    tier="RED",
                    action_code="ACT_6_24M_RED_NRC_REFERRAL",
                    due=date(2026, 10, 17),
                    status="OPEN",
                    client_uuid=str(uuid.uuid4()),
                    updated_at=datetime(2026, 10, 14, tzinfo=timezone.utc),
                    version=1,
                ),
                Action(
                    action_id="act_yellow_overdue",
                    child_id="chd_test_1",
                    created=datetime(2026, 10, 10, tzinfo=timezone.utc),
                    trigger="MAM",
                    tier="YELLOW",
                    action_code="ACT_6_24M_YELLOW_COUNSEL",
                    due=date(2026, 10, 17),
                    status="OPEN",
                    client_uuid=str(uuid.uuid4()),
                    updated_at=datetime(2026, 10, 10, tzinfo=timezone.utc),
                    version=1,
                ),
                Alert(
                    alert_id="alrt_red_overdue",
                    child_id="chd_test_2",
                    created=datetime(2026, 10, 14, tzinfo=timezone.utc),
                    type="SAM",
                    tier="RED",
                ),
            ]
        )
        db.commit()

    sup_headers = {"Authorization": f"Bearer {_login(client, 'usr_sup_01')}"}
    r_esc = client.get(
        f"/api/v1/actions?asof={today.isoformat()}&status=ESCALATED",
        headers=sup_headers,
    )
    assert r_esc.status_code == 200, r_esc.text
    rows = r_esc.json()
    assert len(rows) == 1
    assert rows[0]["action_id"] == "act_red_overdue"
    assert rows[0]["status"] == "ESCALATED"

    with SessionLocal() as db:
        yellow_act = db.get(Action, "act_yellow_overdue")
        assert yellow_act is not None
        assert yellow_act.status == "OPEN"

        red_alert = db.get(Alert, "alrt_red_overdue")
        assert red_alert is not None
        assert red_alert.escalated_to == "usr_sup_01"
