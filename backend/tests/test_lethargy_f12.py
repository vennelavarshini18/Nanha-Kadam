"""Tests for F12: Energy & Activity Check (DANGER_SIGN L2 rule and same-day undo)."""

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
from app.models.core import Attendance, Child, Household, Illness, Measurement, User, Ward
from app.services.auth import get_db
from app.services.risk_engine import compute_child_risk_objects


def _make_child_and_meas(z_wfh: float = 0.0, muac_cm: float = 13.5, l1: str = "NORMAL"):
    asof = date(2026, 10, 15)
    child = Child(
        child_id="chd_ds_1",
        household_id="hh_1",
        ward_id="ward_3",
        dob=date(2023, 6, 1),
        sex="M",
        lbw=False,
        is_scripted=False,
        is_practice=False,
    )
    meas = Measurement(
        meas_id="meas_ds_1",
        child_id="chd_ds_1",
        ward_id="ward_3",
        date=asof,
        age_days=1232,
        weight_kg=14.0 if l1 == "NORMAL" else 10.5,
        len_ht_cm=96.0,
        meas_type="HEIGHT",
        muac_cm=muac_cm,
        oedema=False,
        z_wfh=z_wfh,
        l1_class=l1,
    )
    return child, meas, asof


def test_danger_sign_truth_table_and_one_level_cap() -> None:
    child, green_meas, asof = _make_child_and_meas(z_wfh=0.0, muac_cm=13.5, l1="NORMAL")

    # 1. 1x lethargic on healthy GREEN -> NO DANGER_SIGN, stays GREEN
    att_1 = [Attendance(child_id="chd_ds_1", date=asof, present=True, hcm_taken=True, lethargic=True)]
    r1, reasons1, _, _, _, _ = compute_child_risk_objects(
        child=child, measurements=[green_meas], thr_rows=[], closed_dates=set(),
        att_rows=att_1, overdue_vaccines=0, recent_illnesses=[], asof=asof, lethargy_enabled=True,
    )
    assert "DANGER_SIGN" not in r1.l2_flags
    assert r1.tier == "GREEN"
    assert any(rsn.reason_code == "LETHARGIC_TODAY" for rsn in reasons1)

    # 2. 2x lethargic in 7 days -> DANGER_SIGN fires, raises GREEN -> YELLOW (1 level only)
    att_2 = [
        Attendance(child_id="chd_ds_1", date=date(2026, 10, 12), present=True, hcm_taken=True, lethargic=True),
        Attendance(child_id="chd_ds_1", date=asof, present=True, hcm_taken=True, lethargic=True),
    ]
    r2, _, _, _, act2, _ = compute_child_risk_objects(
        child=child, measurements=[green_meas], thr_rows=[], closed_dates=set(),
        att_rows=att_2, overdue_vaccines=0, recent_illnesses=[], asof=asof, lethargy_enabled=True,
    )
    assert "DANGER_SIGN" in r2.l2_flags
    assert r2.tier == "YELLOW"
    assert act2 is not None and "DANGER_SIGN" in act2.action_code

    # 3. 1x lethargic + MUAC < 12.5 on GREEN -> DANGER_SIGN fires, raises GREEN -> YELLOW
    _, low_muac_meas, _ = _make_child_and_meas(z_wfh=0.0, muac_cm=12.1, l1="NORMAL")
    r3, _, _, _, _, _ = compute_child_risk_objects(
        child=child, measurements=[low_muac_meas], thr_rows=[], closed_dates=set(),
        att_rows=att_1, overdue_vaccines=0, recent_illnesses=[], asof=asof, lethargy_enabled=True,
    )
    assert "DANGER_SIGN" in r3.l2_flags
    assert r3.tier == "YELLOW"

    # 4. 1x lethargic + active illness on GREEN -> DANGER_SIGN fires, raises GREEN -> YELLOW
    ill = [Illness(ill_id="ill_1", child_id="chd_ds_1", start=date(2026, 10, 14), type="FEVER", severity="MODERATE")]
    r4, _, _, _, _, _ = compute_child_risk_objects(
        child=child, measurements=[green_meas], thr_rows=[], closed_dates=set(),
        att_rows=att_1, overdue_vaccines=0, recent_illnesses=ill, asof=asof, lethargy_enabled=True,
    )
    assert "DANGER_SIGN" in r4.l2_flags
    assert r4.tier == "YELLOW"

    # 5. 1x lethargic on YELLOW (MAM) -> DANGER_SIGN fires, raises YELLOW -> RED (1 level only)
    _, mam_meas, _ = _make_child_and_meas(z_wfh=-2.3, muac_cm=12.1, l1="MAM")
    r5, _, _, _, _, _ = compute_child_risk_objects(
        child=child, measurements=[mam_meas], thr_rows=[], closed_dates=set(),
        att_rows=att_1, overdue_vaccines=0, recent_illnesses=[], asof=asof, lethargy_enabled=True,
    )
    assert "DANGER_SIGN" in r5.l2_flags
    assert r5.tier == "RED"


@pytest.fixture()
def lethargy_client():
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
                User(user_id="usr_aww_3", role="AWW", ward_id="ward_3", name="AWW 3", training_status="COMPLETED", badge_on=True),
                Household(household_id="hh_3_1", ward_id="ward_3", wealth_q=2, migrant_flag=False),
                Child(
                    child_id="chd_leth_1",
                    household_id="hh_3_1",
                    ward_id="ward_3",
                    name="Rohan",
                    dob=date(2023, 6, 1),
                    sex="M",
                    lbw=False,
                    is_scripted=False,
                    is_practice=False,
                    client_uuid=str(uuid.uuid4()),
                    updated_at=now_utc,
                    version=1,
                ),
                Measurement(
                    meas_id="meas_leth_1",
                    child_id="chd_leth_1",
                    ward_id="ward_3",
                    date=date(2026, 10, 15),
                    measured_at=now_utc,
                    age_days=1232,
                    weight_kg=14.0,
                    len_ht_cm=96.0,
                    meas_type="HEIGHT",
                    muac_cm=12.1,  # < 12.5 cm -> 1x lethargic triggers DANGER_SIGN
                    oedema=False,
                    z_wfh=-0.2,
                    l1_class="NORMAL",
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


def test_attendance_activity_and_same_day_undo(
    lethargy_client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    headers = {"Authorization": f"Bearer {_login(lethargy_client, 'usr_aww_3')}"}

    monkeypatch.setenv("FEATURE_LETHARGY", "false")
    assert (
        lethargy_client.post(
            "/api/v1/attendance/activity",
            headers=headers,
            json={"child_id": "chd_leth_1", "date": "2026-10-15", "activity_state": "LETHARGIC"},
        ).status_code
        == 404
    )

    monkeypatch.setenv("FEATURE_LETHARGY", "true")
    r_leth = lethargy_client.post(
        "/api/v1/attendance/activity",
        headers=headers,
        json={"child_id": "chd_leth_1", "date": "2026-10-15", "activity_state": "LETHARGIC"},
    )
    assert r_leth.status_code == 200, r_leth.text
    b1 = r_leth.json()
    assert b1["lethargic"] is True
    assert b1["danger_sign_triggered"] is True
    assert b1["tier"] == "RED"
    assert "MISSED_VACCINE" in b1["l2_flags"]
    assert "ANM/PHC" in b1["referral_prompt_hi"]

    # Same-day undo -> reverts to ACTIVE and clears DANGER_SIGN
    r_undo = lethargy_client.post(
        "/api/v1/attendance/activity",
        headers=headers,
        json={"child_id": "chd_leth_1", "date": "2026-10-15", "activity_state": "ACTIVE"},
    )
    assert r_undo.status_code == 200, r_undo.text
    b2 = r_undo.json()
    assert b2["lethargic"] is False
    assert b2["danger_sign_triggered"] is False
    assert b2["tier"] == "YELLOW"
    assert b2["l2_flags"] == ["MISSED_VACCINE"]
    assert b2["referral_prompt_hi"] is None
