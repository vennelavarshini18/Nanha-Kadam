"""Tests for F5: Soft GPS Visit Confirmed Badge (privacy stripping + supervisor summary)."""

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
from app.models.core import Child, Household, User, Visit, Ward
from app.services.auth import get_db


@pytest.fixture()
def gps_client():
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
                User(user_id="usr_sup_01", role="MUKHYA_SEVIKA", ward_id=None, name="Mukhya Sevika", training_status="COMPLETED", badge_on=True),
                Household(household_id="hh_3_1", ward_id="ward_3", wealth_q=2, migrant_flag=False),
                Child(
                    child_id="chd_gps_1",
                    household_id="hh_3_1",
                    ward_id="ward_3",
                    name="Aarav",
                    dob=date(2025, 8, 1),
                    sex="M",
                    lbw=False,
                    is_scripted=False,
                    is_practice=False,
                    client_uuid=str(uuid.uuid4()),
                    updated_at=now_utc,
                    version=1,
                ),
                Visit(
                    visit_id="vis_seed_near",
                    child_id="chd_gps_1",
                    ward_id="ward_3",
                    user_id="usr_aww_3",
                    planned=date(2026, 10, 14),
                    actual=date(2026, 10, 14),
                    type="HOME_VISIT",
                    dist_bucket="<=450m",
                    accuracy_m=30.0,
                    gps_status="NEAR",
                    client_uuid=str(uuid.uuid4()),
                    updated_at=now_utc,
                    version=1,
                ),
                Visit(
                    visit_id="vis_seed_unv",
                    child_id="chd_gps_1",
                    ward_id="ward_3",
                    user_id="usr_aww_3",
                    planned=date(2026, 10, 13),
                    actual=date(2026, 10, 13),
                    type="HOME_VISIT",
                    dist_bucket="UNVERIFIED",
                    accuracy_m=None,
                    gps_status="UNVERIFIED",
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


def test_sync_strips_raw_visit_coordinates_and_preserves_bucket(gps_client) -> None:
    client, SessionLocal = gps_client
    aww_headers = {"Authorization": f"Bearer {_login(client, 'usr_aww_3')}"}

    vis_uuid = str(uuid.uuid4())
    r_push = client.post(
        "/api/v1/sync/push",
        headers=aww_headers,
        json={
            "device_id": "dev_1",
            "records": [
                {
                    "table": "visits",
                    "client_uuid": vis_uuid,
                    "updated_at": datetime(2026, 10, 15, 10, 0, tzinfo=timezone.utc).isoformat(),
                    "version": 1,
                    "payload": {
                        "visit_id": "vis_sync_1",
                        "child_id": "chd_gps_1",
                        "ward_id": "ward_3",
                        "user_id": "usr_aww_3",
                        "planned": "2026-10-15",
                        "actual": "2026-10-15",
                        "type": "HOME_VISIT",
                        "lat": 26.8467,
                        "lng": 80.9462,
                        "dist_bucket": "<=150m",
                        "accuracy_m": 18.0,
                        "gps_status": "VERIFIED",
                        "gps_coaching": "FAST_TRAVEL",
                        "outcome": "COMPLETED",
                    },
                }
            ],
        },
    )
    assert r_push.status_code == 200, r_push.text
    assert r_push.json()["accepted"] == 1

    with SessionLocal() as db:
        v = db.get(Visit, "vis_sync_1")
        assert v is not None
        assert v.lat is None
        assert v.lng is None
        assert v.dist_bucket == "<=150m"
        assert v.accuracy_m == 18.0
        assert v.gps_status == "VERIFIED"
        assert v.gps_coaching == "FAST_TRAVEL"

    sup_headers = {"Authorization": f"Bearer {_login(client, 'usr_sup_01')}"}
    summary = client.get("/api/v1/supervisor/visits/summary", headers=sup_headers)
    assert summary.status_code == 200, summary.text
    assert summary.json()["coaching_count"] == 1
    records = client.get("/api/v1/sync/pull", headers=aww_headers).json()["records"]
    visit = next(row["payload"] for row in records if row["client_uuid"] == vis_uuid)
    assert not {"lat", "lng", "dist_m"} & visit.keys()


def test_supervisor_visits_summary_aggregates_and_no_coords(
    gps_client,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, _ = gps_client
    aww_headers = {"Authorization": f"Bearer {_login(client, 'usr_aww_3')}"}
    sup_headers = {"Authorization": f"Bearer {_login(client, 'usr_sup_01')}"}

    # RBAC: AWW gets 403
    assert client.get("/api/v1/supervisor/visits/summary", headers=aww_headers).status_code == 403

    # Feature flag disabled -> 404 feature_disabled
    monkeypatch.setenv("FEATURE_GPS", "false")
    r_off = client.get("/api/v1/supervisor/visits/summary", headers=sup_headers)
    assert r_off.status_code == 404
    assert r_off.json()["detail"]["code"] == "feature_disabled"

    monkeypatch.setenv("FEATURE_GPS", "true")
    r_sum = client.get("/api/v1/supervisor/visits/summary", headers=sup_headers)
    assert r_sum.status_code == 200, r_sum.text
    body = r_sum.json()
    assert body["total_visits"] == 2
    assert body["verified_count"] == 0
    assert body["near_count"] == 1
    assert body["unverified_count"] == 1
    assert "lat" not in r_sum.text and "lng" not in r_sum.text
