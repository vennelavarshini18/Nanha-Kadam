"""Tests for Task 4: Child Unified Timeline Endpoint (GET /api/v1/child/{id})."""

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
    AshaNote,
    Attendance,
    Child,
    Household,
    Illness,
    Immunisation,
    Measurement,
    Risk,
    RiskReason,
    Thr,
    User,
    Ward,
)
from app.services.auth import get_db


@pytest.fixture()
def timeline_client():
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
                Ward(ward_id="ward_4", village_id="vil_1", ward_no=4, name="Ward 4", is_hero=False, aww_user_id="usr_aww_4"),
                User(user_id="usr_aww_3", role="AWW", ward_id="ward_3", name="AWW 3", training_status="COMPLETED", badge_on=True),
                User(user_id="usr_aww_4", role="AWW", ward_id="ward_4", name="AWW 4", training_status="COMPLETED", badge_on=True),
                User(user_id="usr_asha_3", role="AWW", ward_id="ward_3", name="ASHA 3", training_status="COMPLETED", badge_on=False),
                User(user_id="usr_sup_01", role="MUKHYA_SEVIKA", ward_id=None, name="Mukhya Sevika", training_status="COMPLETED", badge_on=True),
                Household(household_id="hh_3_1", ward_id="ward_3", wealth_q=2, migrant_flag=False),
                Child(
                    child_id="chd_tl_1",
                    household_id="hh_3_1",
                    ward_id="ward_3",
                    name="Kavya",
                    name_hi="काव्या",
                    dob=date(2024, 10, 15),
                    sex="F",
                    lbw=False,
                    is_scripted=False,
                    is_practice=False,
                    client_uuid=str(uuid.uuid4()),
                    updated_at=now_utc,
                    version=1,
                ),
                Measurement(
                    meas_id="meas_tl_1",
                    child_id="chd_tl_1",
                    ward_id="ward_3",
                    date=date(2026, 10, 10),
                    measured_at=now_utc,
                    age_days=725,
                    weight_kg=8.2,
                    len_ht_cm=82.0,
                    meas_type="HEIGHT",
                    muac_cm=12.3,
                    oedema=False,
                    z_wfh=-2.3,
                    l1_class="MAM",
                    tier="YELLOW",
                    client_uuid=str(uuid.uuid4()),
                    updated_at=now_utc,
                    version=1,
                ),
                Attendance(
                    child_id="chd_tl_1",
                    date=date(2026, 10, 12),
                    attendance_id="att_tl_1",
                    ward_id="ward_3",
                    present=True,
                    hcm_taken=True,
                    lethargic=False,
                    client_uuid=str(uuid.uuid4()),
                    updated_at=now_utc,
                    version=1,
                ),
                Thr(
                    child_id="chd_tl_1",
                    period="2026-10",
                    thr_id="thr_tl_1",
                    ward_id="ward_3",
                    entitled=True,
                    collected=False,
                    miss_reason="FAMILY_ABSENT",
                ),
                Illness(
                    ill_id="ill_tl_1",
                    child_id="chd_tl_1",
                    ward_id="ward_3",
                    start=date(2026, 10, 8),
                    type="DIARRHOEA",
                    severity="MODERATE",
                    treated=True,
                    client_uuid=str(uuid.uuid4()),
                    updated_at=now_utc,
                    version=1,
                ),
                Immunisation(
                    child_id="chd_tl_1",
                    vaccine="MR_2",
                    imm_id="imm_tl_1",
                    ward_id="ward_3",
                    due=date(2026, 10, 5),
                    status="OVERDUE",
                    client_uuid=str(uuid.uuid4()),
                    updated_at=now_utc,
                    version=1,
                ),
                AshaNote(
                    note_id="note_tl_1",
                    child_id="chd_tl_1",
                    ward_id="ward_3",
                    date=date(2026, 10, 13),
                    author="usr_asha_3",
                    note_type="HOME_VISIT",
                    text_hi="माँ को ऊपरी आहार के बारे में समझाया गया।",
                    tags=["nutrition"],
                    client_uuid=str(uuid.uuid4()),
                    updated_at=now_utc,
                    version=1,
                ),
                Risk(
                    child_id="chd_tl_1",
                    asof=date(2026, 10, 10),
                    l1_class="MAM",
                    l2_flags=["SILENT_DROPOFF"],
                    p30=0.48,
                    p60=0.56,
                    tier="YELLOW",
                    action_code="ACT_6_24M_YELLOW_THR_FOLLOWUP",
                ),
                RiskReason(
                    reason_id="rsn_tl_1",
                    child_id="chd_tl_1",
                    asof=date(2026, 10, 10),
                    feature="z_wfh",
                    contribution=1.495,
                    reason_code="LOW_WEIGHT_FOR_HEIGHT",
                ),
                Action(
                    action_id="act_tl_closed",
                    child_id="chd_tl_1",
                    created=datetime(2026, 9, 15, tzinfo=timezone.utc),
                    trigger="MAM",
                    tier="YELLOW",
                    action_code="ACT_6_24M_YELLOW_COUNSEL",
                    due=date(2026, 9, 22),
                    status="DONE",
                    client_uuid=str(uuid.uuid4()),
                    updated_at=now_utc,
                    version=1,
                ),
                Action(
                    action_id="act_tl_open",
                    child_id="chd_tl_1",
                    created=now_utc,
                    trigger="SILENT_DROPOFF",
                    tier="YELLOW",
                    action_code="ACT_6_24M_YELLOW_THR_FOLLOWUP",
                    due=date(2026, 10, 22),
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
        yield client
    fastapi_app.dependency_overrides.clear()


def _login(client: TestClient, user_id: str) -> str:
    resp = client.post("/api/v1/auth/login", json={"user_id": user_id, "pin": "1234"})
    assert resp.status_code == 200, resp.text
    return resp.json()["access_token"]


def test_child_unified_timeline_rbac_and_payload(timeline_client: TestClient) -> None:
    # Unauthenticated -> 401
    assert timeline_client.get("/api/v1/child/chd_tl_1").status_code == 401

    # Other ward AWW -> 403
    aww4_headers = {"Authorization": f"Bearer {_login(timeline_client, 'usr_aww_4')}"}
    assert timeline_client.get("/api/v1/child/chd_tl_1", headers=aww4_headers).status_code == 403

    # Missing child -> 404
    aww3_headers = {"Authorization": f"Bearer {_login(timeline_client, 'usr_aww_3')}"}
    assert timeline_client.get("/api/v1/child/chd_missing", headers=aww3_headers).status_code == 404

    # Own ward AWW -> 200 with all registers, risk, active action, and sorted timeline
    resp = timeline_client.get("/api/v1/child/chd_tl_1", headers=aww3_headers)
    assert resp.status_code == 200, resp.text
    data = resp.json()

    assert data["child"]["child_id"] == "chd_tl_1"
    assert data["child"]["name"] == "Kavya"
    assert len(data["measurements"]) == 1
    assert len(data["attendance"]) == 1
    assert len(data["thr"]) == 1
    assert len(data["illness"]) == 1
    assert len(data["immunisation"]) == 1
    assert len(data["asha_notes"]) == 1
    assert data["current_risk"]["tier"] == "YELLOW"
    assert len(data["risk_reasons"]) == 1
    assert data["risk_reasons"][0]["reason_code"] == "LOW_WEIGHT_FOR_HEIGHT"
    assert data["active_action"]["action_id"] == "act_tl_open"

    # Timeline contains all 7 event types sorted descending by event_date
    event_types = {ev["event_type"] for ev in data["timeline"]}
    assert event_types == {
        "MEASUREMENT",
        "ATTENDANCE",
        "THR",
        "ILLNESS",
        "IMMUNISATION",
        "ASHA_NOTE",
        "ACTION",
    }
    dates = [ev["event_date"] for ev in data["timeline"]]
    assert dates == sorted(dates, reverse=True)

    # Supervisor can also access
    sup_headers = {"Authorization": f"Bearer {_login(timeline_client, 'usr_sup_01')}"}
    assert timeline_client.get("/api/v1/child/chd_tl_1", headers=sup_headers).status_code == 200
