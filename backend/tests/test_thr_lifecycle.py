from datetime import timedelta
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.db.base import Base, utc_now
from app.db.thr_ids import family_code, thr_id
from app.main import app
from app.models.core import Child, Household, Thr, User, Ward
from app.models.followups import VisitFollowupEvent
from app.models.thr_lifecycle import ThrCallback, ThrStockLedger
from app.services.auth import get_db
from app.services.thr_lifecycle import today_ist

WARD = "ward_4"
AWW = "usr_aww_4"
SUP = "usr_sup_01"


@pytest.fixture()
def lifecycle_client():
    engine = create_engine("sqlite:///:memory:", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    session = sessionmaker(bind=engine, autoflush=False)
    Base.metadata.create_all(engine)
    with session() as db:
        db.add_all([
            Ward(ward_id=WARD, ward_no=4, village_id="vil_1", aww_user_id=AWW),
            Ward(ward_id="ward_3", ward_no=3, village_id="vil_1", aww_user_id="usr_aww_3"),
            User(user_id=AWW, name="Worker", ward_id=WARD, role="AWW"),
            User(user_id="usr_aww_3", name="Other Worker", ward_id="ward_3", role="AWW"),
            User(user_id=SUP, name="Supervisor", role="MUKHYA_SEVIKA"),
        ])
        for i in range(20):
            house_id = f"hh_lifecycle_{i}"
            db.add(Household(household_id=house_id, ward_id=WARD, wealth_q=2))
            db.add(Child(
                child_id=f"chd_lifecycle_{i}", household_id=house_id, ward_id=WARD,
                name=f"Demo {i}", dob=today_ist() - timedelta(days=600), sex="F",
                caregiver_phone="0000000000" if i == 1 else None,
            ))
        db.commit()

    def override():
        with session() as db:
            yield db

    app.dependency_overrides[get_db] = override
    with TestClient(app) as client:
        yield client, session
    app.dependency_overrides.pop(get_db, None)
    engine.dispose()


def _login(client, user):
    auth = client.post("/api/v1/auth/login", json={"user_id": user, "pin": "1234"})
    assert auth.status_code == 200, auth.text
    return {"Authorization": f"Bearer {auth.json()['access_token']}"}


def _ship(client, headers, packets=8):
    response = client.post("/api/v1/thr/stock/receive", headers=headers, json={
        "batch_code": "UP-SHG-LIFECYCLE", "ward_id": WARD,
        "packets_received": packets, "expiry_date": (today_ist() + timedelta(days=30)).isoformat(),
    })
    assert response.status_code == 201, response.text
    return response.json()


def _pickup(client, headers, index, code=None):
    response = client.post("/api/v1/thr/pickups", headers=headers, json={
        "child_id": f"chd_lifecycle_{index}", "collected_on": today_ist().isoformat(),
        "entered_ration_code": code,
    })
    assert response.status_code == 201, response.text
    return response.json()


def test_receipt_two_pickups_code_verification_and_ward_boundaries(lifecycle_client):
    client, session = lifecycle_client
    worker, supervisor = _login(client, AWW), _login(client, SUP)
    other = _login(client, "usr_aww_3")
    assert client.get(f"/api/v1/thr/stock/{WARD}", headers=other).status_code == 403
    assert client.get("/api/v1/supervisor/thr-reconciliation", headers=worker).status_code == 403
    assert _ship(client, worker)["balance_after"] == 8
    with session() as db:
        code = db.get(Household, "hh_lifecycle_0").family_ration_code
        assert len(code) == 4 and code.isdigit()
    assert _pickup(client, worker, 0, code)["verification_mode"] == "FAMILY_CODE_VERIFIED"
    wrong = "1111" if family_code("hh_lifecycle_1") != "1111" else "2222"
    row = _pickup(client, worker, 1, wrong)
    assert row["verification_mode"] == "UNVERIFIED_AWW_ONLY"
    assert _pickup(client, worker, 1)["stock_ledger_id"] == row["stock_ledger_id"]
    stock = client.get(f"/api/v1/thr/stock/{WARD}", headers=worker).json()
    assert (stock["distributed_packets"], stock["verified_family_packets"], stock["unverified_packets"]) == (2, 1, 1)
    assert stock["remaining_balance"] == 6
    report = client.get(f"/api/v1/supervisor/thr-reconciliation?ward_id={WARD}", headers=supervisor).json()
    assert len(report["callbacks"]) == 4
    flagged = next(item for item in report["callbacks"] if item["child_id"] == "chd_lifecycle_1")
    assert flagged["selection_reason"] == "UNVERIFIED_PICKUP"
    assert flagged["caregiver_phone"] == "0000000000"
    assert "entered_ration_code" not in str(report)
    with session() as db:
        assert db.get(Thr, ("chd_lifecycle_1", today_ist().strftime("%Y-%m"))).entered_ration_code is None
        assert db.query(ThrStockLedger).count() == 3


def test_stockout_does_not_block_unverified_pickup(lifecycle_client):
    client, _ = lifecycle_client
    worker = _login(client, AWW)
    assert client.post("/api/v1/thr/stock/stockout", headers=worker, json={"ward_id": WARD}).status_code == 201
    assert _pickup(client, worker, 1)["needs_review"]
    stock = client.get(f"/api/v1/thr/stock/{WARD}", headers=worker).json()
    assert stock["is_stockout"] and stock["stock_variance"] == -1
    assert _ship(client, worker)["balance_after"] == 7
    assert not client.get(f"/api/v1/thr/stock/{WARD}", headers=worker).json()["is_stockout"]


def test_discrepancy_flags_pickup_and_creates_one_promises_kept_ticket(lifecycle_client):
    client, session = lifecycle_client
    worker, supervisor = _login(client, AWW), _login(client, SUP)
    _ship(client, worker)
    pickup = _pickup(client, worker, 1)
    report = client.get(f"/api/v1/supervisor/thr-reconciliation?ward_id={WARD}", headers=supervisor).json()
    row = next(item for item in report["callbacks"] if item["child_id"] == "chd_lifecycle_1")
    path = f"/api/v1/supervisor/thr-callbacks/{row['id']}/resolve"
    body = {"status": "NOT_RECEIVED_DISCREPANCY", "expected_version": row["version"]}
    assert client.post(path, headers=worker, json=body).status_code == 403
    first = client.post(path, headers=supervisor, json=body)
    assert first.status_code == 200, first.text
    assert client.post(path, headers=supervisor, json=body).json()["version"] == first.json()["version"]
    with session() as db:
        ticket = db.query(VisitFollowupEvent).one()
        assert (ticket.stage, ticket.child_id, ticket.actor_id) == ("REPORTED", pickup["child_id"], SUP)
        assert db.get(Thr, (pickup["child_id"], pickup["period"])).needs_review


def test_offline_ledgers_pickups_and_callback_results_round_trip(lifecycle_client):
    client, session = lifecycle_client
    worker, supervisor = _login(client, AWW), _login(client, SUP)
    since = client.get("/api/v1/sync/pull", headers=supervisor).json()["server_ts"]
    day, cycle = today_ist().isoformat(), today_ist().strftime("%Y-%m")
    receipt_id = str(uuid4())
    pickup_id = thr_id("distribution", "chd_lifecycle_1", cycle)

    def record(table, key, payload, version=1):
        return {"table": table, "client_uuid": key, "updated_at": utc_now().isoformat(), "version": version, "payload": payload}

    requests = [
        record("thr_stock_ledger", receipt_id, {"ward_id": WARD, "entry_type": "DISPATCH_RECEIVED",
               "batch_code": "UP-SHG-SYNC", "packets_received": 10,
               "received_on": day, "expiry_date": (today_ist() + timedelta(days=60)).isoformat()}),
        record("thr_pickups", pickup_id, {"child_id": "chd_lifecycle_1", "collected_on": day}),
    ]
    for _ in range(2):
        pushed = client.post("/api/v1/sync/push", headers=worker, json={"device_id": "test", "records": requests})
        assert pushed.status_code == 200 and pushed.json()["accepted"] == 2, pushed.text
    report = client.get(f"/api/v1/supervisor/thr-reconciliation?ward_id={WARD}", headers=supervisor).json()
    callback = next(item for item in report["callbacks"] if item["child_id"] == "chd_lifecycle_1")
    request = record("thr_callbacks", callback["id"], {"ward_id": WARD, "cycle_month": cycle,
                     "expected_version": callback["version"], "status": "CONFIRMED_RECEIVED"}, callback["version"] + 1)
    for _ in range(2):
        pushed = client.post("/api/v1/sync/push", headers=supervisor, json={"device_id": "test", "records": [request]})
        assert pushed.status_code == 200 and pushed.json()["accepted"] == 1, pushed.text
    pull = client.get("/api/v1/sync/pull", headers=supervisor, params={"since": since}).json()
    assert {r["payload"]["id"] for r in pull["records"] if r["table"] == "thr_stock_ledger"} == {receipt_id, pickup_id}
    assert next(r["payload"]["status"] for r in pull["records"] if r["client_uuid"] == callback["id"]) == "CONFIRMED_RECEIVED"
    assert pull["ration_updates"][0]["verification_mode"] == "UNVERIFIED_AWW_ONLY"
    assert not any(r["table"] == "thr_callbacks" for r in client.get("/api/v1/sync/pull", headers=worker).json()["records"])
    with session() as db:
        assert db.query(ThrStockLedger).count() == 2
        assert db.get(ThrCallback, callback["id"]).version == callback["version"] + 1


def test_ivrs_retry_creates_next_job_and_replayed_result_is_idempotent(lifecycle_client):
    client, _ = lifecycle_client
    worker, supervisor = _login(client, AWW), _login(client, SUP)
    _pickup(client, worker, 1)
    path = f"/api/v1/supervisor/thr-ivrs/jobs?ward_id={WARD}"
    response = client.get(path, headers=supervisor).json()
    first, = response["jobs"]
    assert response["language"] == "hi-IN"
    result_path = f"/api/v1/supervisor/thr-ivrs/{first['callback_id']}/result"
    retry = {"expected_version": first["version"]}
    assert client.post(result_path, headers=supervisor, json=retry).json()["status"] == "NO_ANSWER_RETRY"
    assert client.post(result_path, headers=supervisor, json=retry).json()["version"] == first["version"] + 1
    next_job, = client.get(path, headers=supervisor).json()["jobs"]
    assert next_job["job_id"] != first["job_id"]
    result = client.post(result_path, headers=supervisor, json={"digit": "1", "expected_version": next_job["version"]}).json()
    assert result["status"] == "CONFIRMED_RECEIVED"
    assert result["callback_channel"] == "HINDI_IVRS"
    assert not client.get(path, headers=supervisor).json()["jobs"]
