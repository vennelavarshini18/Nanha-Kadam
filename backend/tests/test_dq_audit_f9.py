"""Tests for F9: Data-Quality Audit View, detectors, LIVE VHSND exemption, and resolve."""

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
from app.models.core import Child, Household, Measurement, MeasurementAudit, User, VhsndSession, Ward
from app.services.auth import get_db
from app.services.dq_detectors import detect_heaping_share, run_dq_detectors


def test_detect_heaping_share_threshold_and_min_n() -> None:
    assert detect_heaping_share([8.0] * 19, min_n=20, share_max=0.40) is None
    assert detect_heaping_share([8.0] * 20, min_n=20, share_max=0.40) == 1.0
    varied = [round(8.0 + (i % 10) * 0.1, 1) for i in range(20)]
    assert detect_heaping_share(varied, min_n=20, share_max=0.40) is None


@pytest.fixture()
def dq_client():
    engine = create_engine(
        "sqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    TestingSessionLocal = sessionmaker(bind=engine, autoflush=False, autocommit=False)
    Base.metadata.create_all(bind=engine)

    now_utc = datetime(2026, 10, 15, 10, 0, tzinfo=timezone.utc)
    with TestingSessionLocal() as db:
        db.add_all(
            [
                Ward(ward_id="ward_3", village_id="vil_1", ward_no=3, name="Ward 3", is_hero=True, aww_user_id="usr_aww_3"),
                Ward(ward_id="ward_5", village_id="vil_1", ward_no=5, name="Ward 5", is_hero=False, aww_user_id="usr_aww_5"),
                User(user_id="usr_aww_3", role="AWW", ward_id="ward_3", name="AWW 3", training_status="COMPLETED", badge_on=True),
                User(user_id="usr_aww_5", role="AWW", ward_id="ward_5", name="AWW 5", training_status="COMPLETED", badge_on=True),
                User(user_id="usr_sup_01", role="MUKHYA_SEVIKA", ward_id=None, name="Mukhya Sevika", training_status="COMPLETED", badge_on=True),
                Household(household_id="hh_3_1", ward_id="ward_3", wealth_q=2, migrant_flag=False),
                Household(household_id="hh_5_1", ward_id="ward_5", wealth_q=2, migrant_flag=False),
                Child(
                    child_id="chd_dq_3",
                    household_id="hh_3_1",
                    ward_id="ward_3",
                    name="Child 3",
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
                    child_id="chd_dq_5",
                    household_id="hh_5_1",
                    ward_id="ward_5",
                    name="Child 5",
                    dob=date(2025, 1, 1),
                    sex="F",
                    lbw=False,
                    is_scripted=False,
                    is_practice=False,
                    client_uuid=str(uuid.uuid4()),
                    updated_at=now_utc,
                    version=1,
                ),
                VhsndSession(
                    session_id="ses_live_3",
                    ward_id="ward_3",
                    session_date=date(2026, 10, 15),
                    started_at=now_utc,
                    n_due=6,
                    n_measured=6,
                    n_absent=0,
                    mode="LIVE",
                    client_uuid=str(uuid.uuid4()),
                    updated_at=now_utc,
                    version=1,
                ),
            ]
        )

        # Ward 3: 6 LIVE VHSND measurements in 30 seconds -> EXEMPT from BULK_ENTRY
        for idx in range(6):
            mid = f"meas_live_{idx}"
            ts = now_utc + timedelta(seconds=idx * 5)
            db.add(
                Measurement(
                    meas_id=mid,
                    child_id="chd_dq_3",
                    ward_id="ward_3",
                    date=date(2026, 10, 15),
                    measured_at=ts,
                    age_days=650,
                    weight_kg=round(8.1 + idx * 0.1, 1),
                    len_ht_cm=round(70.0 + idx * 0.2, 1),
                    meas_type="LENGTH",
                    session_id="ses_live_3",
                    entry_mode="LIVE",
                    client_uuid=str(uuid.uuid4()),
                    updated_at=ts,
                    version=1,
                )
            )
            db.add(
                MeasurementAudit(
                    meas_id=mid,
                    entered_by="usr_aww_3",
                    entered_at=ts,
                    entry_method="TYPED",
                    accepted=True,
                )
            )

        # Ward 5: Shrinking height (68 -> 62), Implausible gain (+3.0), Repeated value, Backfill
        trajectory = [
            ("meas_w5_1", date(2026, 8, 1), 8.0, 68.0, None, now_utc - timedelta(days=75)),
            ("meas_w5_2", date(2026, 9, 1), 8.0, 68.0, None, now_utc - timedelta(days=44)),
            ("meas_w5_3", date(2026, 9, 15), 8.0, 68.0, None, now_utc - timedelta(days=30)),
            ("meas_w5_4", date(2026, 10, 1), 11.0, 62.0, "BACKFILL", now_utc),
        ]
        for mid, dt, wt, ht, emode, ent_ts in trajectory:
            db.add(
                Measurement(
                    meas_id=mid,
                    child_id="chd_dq_5",
                    ward_id="ward_5",
                    date=dt,
                    measured_at=ent_ts,
                    age_days=600,
                    weight_kg=wt,
                    len_ht_cm=ht,
                    meas_type="LENGTH",
                    entry_mode=emode,
                    client_uuid=str(uuid.uuid4()),
                    updated_at=ent_ts,
                    version=1,
                )
            )
            db.add(
                MeasurementAudit(
                    meas_id=mid,
                    entered_by="usr_aww_5",
                    entered_at=ent_ts,
                    entry_method="TYPED",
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


def test_dq_events_live_exemption_and_resolve(
    dq_client,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, _ = dq_client
    sup_headers = {"Authorization": f"Bearer {_login(client, 'usr_sup_01')}"}

    # Feature flag off -> 404
    monkeypatch.setenv("FEATURE_DQ_AUDIT", "false")
    assert client.get("/api/v1/supervisor/dq/events", headers=sup_headers).status_code == 404

    monkeypatch.setenv("FEATURE_DQ_AUDIT", "true")
    r_dq = client.get("/api/v1/supervisor/dq", headers=sup_headers)
    assert r_dq.status_code == 200, r_dq.text
    dq_summary = r_dq.json()
    # Ward 3 LIVE VHSND entries must NOT produce same_minute_bulk or BULK_ENTRY
    assert dq_summary["total_same_minute_batches"] == 0
    assert "BULK_ENTRY" not in dq_summary["events_by_type"]
    assert dq_summary["events_by_type"].get("SHRINKING_HEIGHT", 0) >= 1
    assert dq_summary["events_by_type"].get("IMPLAUSIBLE_GAIN", 0) >= 1
    assert dq_summary["events_by_type"].get("REPEATED_VALUE", 0) >= 1
    assert dq_summary["events_by_type"].get("BACKFILL_ENTRY", 0) >= 1
    assert dq_summary["unresolved_events_count"] >= 4

    # Drill-down list
    r_ev = client.get("/api/v1/supervisor/dq/events?type=SHRINKING_HEIGHT&resolved=false", headers=sup_headers)
    assert r_ev.status_code == 200, r_ev.text
    ev_list = r_ev.json()
    assert len(ev_list) == 1
    dq_id = ev_list[0]["dq_id"]

    # Resolve event
    r_res = client.post(
        f"/api/v1/supervisor/dq/{dq_id}/resolve",
        headers=sup_headers,
        json={"status": "re-measured", "note": "AWW re-checked height at centre"},
    )
    assert r_res.status_code == 200, r_res.text
    assert r_res.json()["resolved"] is True
    assert "re-measured" in r_res.json()["resolution"]

    # Verify resolved=false filter no longer returns it
    r_ev2 = client.get("/api/v1/supervisor/dq/events?type=SHRINKING_HEIGHT&resolved=false", headers=sup_headers)
    assert r_ev2.json() == []
