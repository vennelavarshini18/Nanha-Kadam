"""Tests for Task 6: Supervisor Dashboard Endpoints (summary, dq, thr, readiness)."""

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
from app.models.core import (
    Action,
    Child,
    Household,
    Measurement,
    MeasurementAudit,
    Referral,
    Risk,
    Thr,
    TrainingProgress,
    User,
    Ward,
)
from app.services.auth import get_db


@pytest.fixture()
def sup_client():
    engine = create_engine(
        "sqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    TestingSessionLocal = sessionmaker(bind=engine, autoflush=False, autocommit=False)
    Base.metadata.create_all(bind=engine)

    now_utc = datetime(2026, 10, 15, 10, 0, 10, tzinfo=timezone.utc)
    with TestingSessionLocal() as db:
        db.add_all(
            [
                Ward(ward_id="ward_3", village_id="vil_1", ward_no=3, name="Ward 3", is_hero=True, aww_user_id="usr_aww_3"),
                Ward(ward_id="ward_5", village_id="vil_1", ward_no=5, name="Ward 5", is_hero=False, aww_user_id="usr_aww_5"),
                User(
                    user_id="usr_aww_3",
                    role="AWW",
                    ward_id="ward_3",
                    name="Sunita",
                    training_status="COMPLETED",
                    badge_on=True,
                    abhyas_completed=True,
                ),
                User(
                    user_id="usr_aww_5",
                    role="AWW",
                    ward_id="ward_5",
                    name="Rekha",
                    training_status="IN_PROGRESS",
                    badge_on=False,
                    abhyas_completed=False,
                ),
                User(
                    user_id="usr_sup_01",
                    role="MUKHYA_SEVIKA",
                    ward_id=None,
                    name="Mukhya Sevika",
                    training_status="COMPLETED",
                    badge_on=True,
                ),
                Household(household_id="hh_3_1", ward_id="ward_3", wealth_q=2, migrant_flag=False),
                Household(household_id="hh_5_1", ward_id="ward_5", wealth_q=2, migrant_flag=False),
                Child(
                    child_id="chd_sup_1",
                    household_id="hh_3_1",
                    ward_id="ward_3",
                    name="Child 1",
                    dob=date(2025, 1, 1),
                    sex="M",
                    lbw=False,
                    is_scripted=False,
                    is_practice=False,
                    client_uuid=str(uuid.uuid4()),
                    updated_at=now_utc,
                    version=1,
                ),
                Child(
                    child_id="chd_sup_2",
                    household_id="hh_3_1",
                    ward_id="ward_3",
                    name="Child 2",
                    dob=date(2025, 2, 1),
                    sex="F",
                    lbw=False,
                    is_scripted=False,
                    is_practice=False,
                    client_uuid=str(uuid.uuid4()),
                    updated_at=now_utc,
                    version=1,
                ),
                Child(
                    child_id="chd_sup_3",
                    household_id="hh_5_1",
                    ward_id="ward_5",
                    name="Child 3",
                    dob=date(2025, 3, 1),
                    sex="M",
                    lbw=False,
                    is_scripted=False,
                    is_practice=False,
                    client_uuid=str(uuid.uuid4()),
                    updated_at=now_utc,
                    version=1,
                ),
                Risk(child_id="chd_sup_1", asof=date(2026, 10, 15), l1_class="NORMAL", l2_flags=[], p30=0.1, p60=0.15, tier="GREEN", action_code="ACT_ROUTINE"),
                Risk(child_id="chd_sup_2", asof=date(2026, 10, 15), l1_class="SAM", l2_flags=[], p30=0.85, p60=0.9, tier="RED", action_code="ACT_RED_NRC"),
                Risk(child_id="chd_sup_3", asof=date(2026, 10, 15), l1_class="MAM", l2_flags=[], p30=0.45, p60=0.55, tier="YELLOW", action_code="ACT_YELLOW_COUNSEL"),
                Action(
                    action_id="act_sup_esc",
                    child_id="chd_sup_2",
                    created=now_utc,
                    trigger="SAM",
                    tier="RED",
                    action_code="ACT_RED_NRC",
                    due=date(2026, 10, 14),
                    status="ESCALATED",
                    client_uuid=str(uuid.uuid4()),
                    updated_at=now_utc,
                    version=1,
                ),
                Referral(
                    ref_id="ref_sup_sent",
                    child_id="chd_sup_2",
                    ward_id="ward_3",
                    created=now_utc,
                    criteria="SAM",
                    status="SENT",
                    client_uuid=str(uuid.uuid4()),
                    updated_at=now_utc,
                    version=1,
                ),
                Referral(
                    ref_id="ref_sup_admitted",
                    child_id="chd_sup_1",
                    ward_id="ward_3",
                    created=now_utc,
                    criteria="SAM",
                    status="ADMITTED",
                    admitted_on=date(2026, 10, 14),
                    client_uuid=str(uuid.uuid4()),
                    updated_at=now_utc,
                    version=1,
                ),
                # Shrinking height for chd_sup_3 (68.0 -> 62.0)
                Measurement(
                    meas_id="meas_dq_1",
                    child_id="chd_sup_3",
                    ward_id="ward_5",
                    date=date(2026, 9, 15),
                    measured_at=datetime(2026, 9, 15, 10, 0, tzinfo=timezone.utc),
                    age_days=560,
                    weight_kg=8.0,
                    len_ht_cm=68.0,
                    meas_type="LENGTH",
                    client_uuid=str(uuid.uuid4()),
                    updated_at=now_utc,
                    version=1,
                ),
                Measurement(
                    meas_id="meas_dq_2",
                    child_id="chd_sup_3",
                    ward_id="ward_5",
                    date=date(2026, 10, 15),
                    measured_at=now_utc,
                    age_days=590,
                    weight_kg=8.5,
                    len_ht_cm=62.0,
                    meas_type="LENGTH",
                    client_uuid=str(uuid.uuid4()),
                    updated_at=now_utc,
                    version=1,
                ),
            ]
        )

        # 5 heaped measurements by usr_aww_5 within same minute (10:00)
        for idx, wt in enumerate([8.0, 8.5, 9.0, 9.5, 10.0], start=1):
            mid = f"meas_heap_{idx}"
            ts = datetime(2026, 10, 15, 10, 0, idx, tzinfo=timezone.utc)
            db.add(
                Measurement(
                    meas_id=mid,
                    child_id="chd_sup_2",
                    ward_id="ward_5",
                    date=date(2026, 10, 15),
                    measured_at=ts,
                    age_days=590 + idx,
                    weight_kg=wt,
                    len_ht_cm=70.0,
                    meas_type="LENGTH",
                    client_uuid=str(uuid.uuid4()),
                    updated_at=ts,
                    version=1,
                )
            )
            db.add(
                MeasurementAudit(
                    meas_id=mid,
                    entered_by="usr_aww_5",
                    entered_at=ts,
                    entry_method="TYPED",
                    accepted=True,
                )
            )

        # THR rows for 2026-10
        db.add_all(
            [
                Thr(child_id="chd_sup_1", period="2026-10", thr_id="thr_1", ward_id="ward_3", entitled=True, collected=True),
                Thr(child_id="chd_sup_2", period="2026-10", thr_id="thr_2", ward_id="ward_3", entitled=True, collected=False, miss_reason="FAMILY_ABSENT"),
                Thr(child_id="chd_sup_3", period="2026-10", thr_id="thr_3", ward_id="ward_5", entitled=True, collected=False, miss_reason="STOCKOUT"),
                TrainingProgress(user_id="usr_aww_3", module="MOD_L0", attempt=1, ward_id="ward_3", module_name="Data Quality", status="COMPLETED", score=92.0),
                TrainingProgress(user_id="usr_aww_5", module="MOD_L0", attempt=1, ward_id="ward_5", module_name="Data Quality", status="IN_PROGRESS", score=55.0),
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
        yield client
    fastapi_app.dependency_overrides.clear()


def _login(client: TestClient, user_id: str) -> str:
    resp = client.post("/api/v1/auth/login", json={"user_id": user_id, "pin": "1234"})
    assert resp.status_code == 200, resp.text
    return resp.json()["access_token"]


def test_supervisor_rbac_rejects_aww_and_unauth(sup_client: TestClient) -> None:
    aww_headers = {"Authorization": f"Bearer {_login(sup_client, 'usr_aww_3')}"}
    for path in (
        "/api/v1/supervisor/summary",
        "/api/v1/supervisor/dq",
        "/api/v1/supervisor/thr",
        "/api/v1/supervisor/readiness",
    ):
        assert sup_client.get(path).status_code == 401
        assert sup_client.get(path, headers=aww_headers).status_code == 403


def test_supervisor_summary_dq_thr_readiness(sup_client: TestClient) -> None:
    sup_headers = {"Authorization": f"Bearer {_login(sup_client, 'usr_sup_01')}"}

    # 1. Summary
    r_sum = sup_client.get("/api/v1/supervisor/summary", headers=sup_headers)
    assert r_sum.status_code == 200, r_sum.text
    s = r_sum.json()
    assert s["total_children"] == 3
    assert s["tier_counts"] == {"GREEN": 1, "YELLOW": 1, "RED": 1, "UNSCORED": 0}
    assert s["escalated_actions"] == 1
    assert s["unconfirmed_nrc_count"] == 1
    assert s["has_unconfirmed_nrc_banner"] is True
    assert s["unconfirmed_nrc_referrals"][0]["ref_id"] == "ref_sup_sent"

    # 2. DQ
    r_dq = sup_client.get("/api/v1/supervisor/dq", headers=sup_headers)
    assert r_dq.status_code == 200, r_dq.text
    dq = r_dq.json()
    assert dq["total_same_minute_batches"] == 1
    assert dq["same_minute_bulk"][0]["user_id"] == "usr_aww_5"
    assert dq["same_minute_bulk"][0]["count"] == 5
    assert dq["total_shrinking_heights"] >= 1
    assert any(sh["prev_cm"] == 68.0 and sh["curr_cm"] == 62.0 for sh in dq["shrinking_heights"])
    assert dq["total_heaping_flagged"] == 1
    assert dq["terminal_digit_heaping"][0]["heaping_rate"] == 1.0

    # 3. THR
    r_thr = sup_client.get("/api/v1/supervisor/thr", headers=sup_headers)
    assert r_thr.status_code == 200, r_thr.text
    thr = r_thr.json()
    assert thr["period"] == "2026-10"
    assert thr["total_entitled"] == 3
    assert thr["total_collected"] == 1
    assert thr["total_stockout"] == 1
    assert thr["total_family_absent"] == 1
    by_ward = {w["ward_id"]: w for w in thr["wards"]}
    assert by_ward["ward_3"]["family_absent_count"] == 1
    assert by_ward["ward_5"]["stockout_count"] == 1

    # 4. Readiness
    r_ready = sup_client.get("/api/v1/supervisor/readiness", headers=sup_headers)
    assert r_ready.status_code == 200, r_ready.text
    ready = r_ready.json()
    assert ready["total_awws"] == 2
    assert ready["abhyas_completed_count"] == 1
    assert ready["training_completed_count"] == 1
    aww_map = {a["user_id"]: a for a in ready["awws"]}
    assert aww_map["usr_aww_3"]["abhyas_completed"] is True
    assert aww_map["usr_aww_3"]["modules_completed"] == 1
    assert aww_map["usr_aww_3"]["readiness_status"] == "FIELD_READY"
    assert aww_map["usr_aww_5"]["abhyas_completed"] is False
    assert aww_map["usr_aww_5"]["readiness_status"] == "IN_TRAINING"

def test_ward_audit_scope_sync_receipt_and_worker_assignment(sup_client):
    worker = {"Authorization": f"Bearer {_login(sup_client, 'usr_aww_3')}"}
    supervisor = {"Authorization": f"Bearer {_login(sup_client, 'usr_sup_01')}"}
    endpoint = "/api/v1/supervisor/ward-audit"
    params = {"asof": "2026-10-15", "ward_id": "ward_3", "age_group": "HOME"}
    assert sup_client.get(endpoint, headers=worker, params=params).status_code == 403
    assert sup_client.get("/api/v1/sync/pull", headers=worker).status_code == 200
    response = sup_client.get(endpoint, headers=supervisor, params=params)
    assert response.status_code == 200, response.text
    payload = response.json()
    [ward] = payload["wards"]
    assert ward["ward_id"] == "ward_3"
    assert ward["urgent"]["count"] == 1 and ward["urgent"]["total"] == 2
    assert ward["last_sync_at"] == payload["last_sync_at"]["ward_3"]
    assert ward["last_sync_label"].startswith("Synced ")
    assert "post_sam_recovered" in ward and "gps_verified_pct" in ward and "dq_alerts_count" in ward
    assert set(ward["trend_30d"]) == {"urgent", "watch", "recovery", "health", "coverage", "gps", "quality", "field", "closure", "stockout"}

    case_id = str(uuid.uuid4())

    def push(stage, headers, event_id, **fields):
        return sup_client.post("/api/v1/sync/push", headers=headers, json={"device_id": "audit-test", "records": [{
            "table": "visit_followup_events", "updated_at": "2026-10-15T06:00:00Z",
            "client_uuid": event_id, "version": 1,
            "payload": {"followup_id": case_id, "stage": stage, "child_id": "chd_sup_2",
                        "note": "Ward audit follow-up", **fields},
        }]}).json()

    fields = {"due": "2026-10-15", "owner": "AWW", "task": "Check care follow-up"}
    assert push("ASSIGNED", worker, case_id, **fields)["accepted"] == 0
    assert push("ASSIGNED", supervisor, case_id, **fields)["accepted"] == 1
    assert push("ASSIGNED", supervisor, case_id, **fields)["accepted"] == 1
    assert push("REMINDED", supervisor, str(uuid.uuid4()))["accepted"] == 1
    assert push("CONFIRMED", worker, str(uuid.uuid4()))["accepted"] == 1

    pull = sup_client.get("/api/v1/sync/pull", headers=worker).json()
    assert {row["payload"]["stage"] for row in pull["records"]
            if row["table"] == "visit_followup_events" and row["payload"]["followup_id"] == case_id} == {
                "ASSIGNED", "REMINDED", "CONFIRMED",
            }
