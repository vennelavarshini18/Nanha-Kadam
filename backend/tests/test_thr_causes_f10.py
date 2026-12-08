"""Tests for F10: THR / Ration Bottleneck View, supply reports, and CDPO draft."""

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
from app.models.core import Child, Household, Thr, User, Ward
from app.services.auth import get_db


@pytest.fixture()
def thr_client():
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
                Household(household_id="hh_3_1", ward_id="ward_3", wealth_q=2, migrant_flag=False),
                Household(household_id="hh_4_1", ward_id="ward_4", wealth_q=2, migrant_flag=True),
            ]
        )

        # Ward 3: 4 entitled -> 1 STOCKOUT (exact 25% -> bottleneck!), 2 collected, 1 FAMILY_ABSENT
        for idx, (col, reason) in enumerate(
            [(True, None), (True, None), (False, "STOCKOUT"), (False, "FAMILY_ABSENT")],
            start=1,
        ):
            cid = f"chd_t3_{idx}"
            db.add(
                Child(
                    child_id=cid,
                    household_id="hh_3_1",
                    ward_id="ward_3",
                    name=f"W3 {idx}",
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
            db.add(
                Thr(
                    child_id=cid,
                    period="2026-10",
                    thr_id=f"thr_t3_{idx}",
                    ward_id="ward_3",
                    entitled=True,
                    collected=col,
                    miss_reason=reason,
                )
            )

        # Ward 4: 5 entitled -> 1 STOCKOUT (20% < 25% -> NOT bottleneck), 3 collected, 1 MIGRATED
        for idx, (col, reason) in enumerate(
            [(True, None), (True, None), (True, None), (False, "STOCKOUT"), (False, "MIGRATED")],
            start=1,
        ):
            cid = f"chd_t4_{idx}"
            db.add(
                Child(
                    child_id=cid,
                    household_id="hh_4_1",
                    ward_id="ward_4",
                    name=f"W4 {idx}",
                    dob=date(2025, 1, 1),
                    sex="F",
                    lbw=False,
                    is_scripted=False,
                    is_practice=False,
                    client_uuid=str(uuid.uuid4()),
                    updated_at=now_utc,
                    version=1,
                )
            )
            db.add(
                Thr(
                    child_id=cid,
                    period="2026-10",
                    thr_id=f"thr_t4_{idx}",
                    ward_id="ward_4",
                    entitled=True,
                    collected=col,
                    miss_reason=reason,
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
        yield client
    fastapi_app.dependency_overrides.clear()


def _login(client: TestClient, user_id: str) -> str:
    resp = client.post("/api/v1/auth/login", json={"user_id": user_id, "pin": "1234"})
    assert resp.status_code == 200, resp.text
    return resp.json()["access_token"]


def test_supply_report_and_thr_causes_bottleneck(
    thr_client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    aww3_headers = {"Authorization": f"Bearer {_login(thr_client, 'usr_aww_3')}"}
    sup_headers = {"Authorization": f"Bearer {_login(thr_client, 'usr_sup_01')}"}

    # Feature flag disabled -> 404
    monkeypatch.setenv("FEATURE_THR_VIEW", "false")
    assert thr_client.get("/api/v1/supervisor/thr/causes", headers=sup_headers).status_code == 404

    monkeypatch.setenv("FEATURE_THR_VIEW", "true")

    # Worker files a supply report (idempotent on client_uuid)
    rep_uuid = str(uuid.uuid4())
    r_rep1 = thr_client.post(
        "/api/v1/supply/report",
        headers=aww3_headers,
        json={"ward_id": "ward_3", "month": "2026-10", "kind": "STOCKOUT", "note": "Zero packets left", "client_uuid": rep_uuid},
    )
    assert r_rep1.status_code == 201, r_rep1.text
    r_rep2 = thr_client.post(
        "/api/v1/supply/report",
        headers=aww3_headers,
        json={"ward_id": "ward_3", "month": "2026-10", "kind": "STOCKOUT", "note": "Zero packets left", "client_uuid": rep_uuid},
    )
    assert r_rep2.json()["report_id"] == r_rep1.json()["report_id"]

    # Older clients also queued the same report with a locally generated primary key.
    cursor = thr_client.get("/api/v1/sync/pull", headers=sup_headers).json()["server_ts"]
    legacy = thr_client.post(
        "/api/v1/sync/push",
        headers=aww3_headers,
        json={
            "device_id": "legacy-1",
            "records": [{
                "table": "supply_reports", "client_uuid": rep_uuid,
                "updated_at": "2026-10-15T09:00:00Z",
                "payload": {
                    "report_id": "sup_local_legacy", "ward_id": "ward_3", "month": "2026-10",
                    "kind": "STOCKOUT", "note": "Zero packets left",
                },
            }],
        },
    )
    assert legacy.status_code == 200, legacy.text
    assert legacy.json()["accepted"] == 1
    assert legacy.json()["conflicts"] == []
    delta = thr_client.get("/api/v1/sync/pull", headers=sup_headers, params={"since": cursor}).json()
    reports = [record for record in delta["records"] if record["table"] == "supply_reports"]
    assert [record["payload"]["report_id"] for record in reports] == [r_rep1.json()["report_id"]]

    # Supervisor causes & bottleneck check
    r_causes = thr_client.get("/api/v1/supervisor/thr/causes?period=2026-10", headers=sup_headers)
    assert r_causes.status_code == 200, r_causes.text
    body = r_causes.json()
    assert body["bottleneck_threshold"] == 0.25
    assert body["bottleneck_wards"] == ["ward_3"]
    assert "वार्ड 3" in body["cdpo_draft_hi"]
    assert "CDPO" in body["cdpo_draft_hi"]
    assert len(body["supply_reports"]) == 1

    by_ward = {w["ward_id"]: w for w in body["wards"]}
    assert by_ward["ward_3"]["stockout_rate"] == 0.25
    assert by_ward["ward_3"]["is_bottleneck"] is True
    assert by_ward["ward_3"]["family_absent_count"] == 1
    assert by_ward["ward_4"]["stockout_rate"] == 0.2
    assert by_ward["ward_4"]["is_bottleneck"] is False
    assert by_ward["ward_4"]["migrated_count"] == 1
