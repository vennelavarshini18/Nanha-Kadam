"""Tests for F3: Vaccination Tracker (vaccine_status, L2 MISSED_VACCINE, and API endpoints)."""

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
from app.models.core import Child, Household, Immunisation, Measurement, User, Ward
from app.services.auth import get_db
from app.services.risk_engine import compute_child_risk_objects
from app.services.vaccines import vaccine_status


def test_vaccine_status_all_states_and_boundaries() -> None:
    dob = date(2026, 1, 1)
    dose = {
        "dose_code": "OPV-1",
        "due_days": 42,
        "window_start_days": 42,
        "window_end_days": 69,
    }

    # An administration counts on its date and in later snapshots.
    assert vaccine_status(dob, dose, given_on=date(2026, 2, 15), asof=date(2026, 10, 1)) == "GIVEN"
    assert vaccine_status(dob, dose, given_on=date(2026, 2, 15), asof=date(2026, 2, 14)) == "DUE"

    # UNKNOWN for lost card or missing DOB
    assert vaccine_status(dob, dose, source="UNKNOWN", asof=date(2026, 3, 1)) == "UNKNOWN"
    assert vaccine_status(None, dose, asof=date(2026, 3, 1)) == "UNKNOWN"

    # UPCOMING: 1 day before window_start_days (day 41 -> 2026-02-11)
    assert vaccine_status(dob, dose, asof=date(2026, 2, 11), grace_days=14) == "UPCOMING"

    # DUE: exact start (day 42 -> 2026-02-12) and exact grace end (69 + 14 = 83 -> 2026-03-25)
    assert vaccine_status(dob, dose, asof=date(2026, 2, 12), grace_days=14) == "DUE"
    assert vaccine_status(dob, dose, asof=date(2026, 3, 25), grace_days=14) == "DUE"

    # OVERDUE: 1 day after grace end (day 84 -> 2026-03-26)
    assert vaccine_status(dob, dose, asof=date(2026, 3, 26), grace_days=14) == "OVERDUE"


def test_missed_vaccine_l2_tier_cap_and_flag_gate(monkeypatch: pytest.MonkeyPatch) -> None:
    asof = date(2026, 10, 15)
    child = Child(
        child_id="chd_v_rule",
        household_id="hh_1",
        ward_id="ward_3",
        dob=date(2025, 10, 15),
        sex="M",
        lbw=False,
        is_scripted=False,
        is_practice=False,
    )
    normal_meas = Measurement(
        meas_id="meas_v_1",
        child_id="chd_v_rule",
        ward_id="ward_3",
        date=asof,
        age_days=365,
        weight_kg=9.6,
        len_ht_cm=75.0,
        meas_type="LENGTH",
        muac_cm=13.8,
        oedema=False,
        z_wfh=0.1,
        l1_class="NORMAL",
    )

    # GREEN + MISSED_VACCINE -> YELLOW (never RED)
    risk_y, _, _, _, action_y, _ = compute_child_risk_objects(
        child=child,
        measurements=[normal_meas],
        thr_rows=[],
        closed_dates=set(),
        att_rows=[],
        overdue_vaccines=2,
        recent_illnesses=[],
        asof=asof,
        vaccines_enabled=True,
    )
    assert "MISSED_VACCINE" in risk_y.l2_flags
    assert risk_y.tier == "YELLOW"
    assert action_y is not None
    assert action_y.action_code == "ACT_6_24M_YELLOW_MISSED_VACCINE"

    # Disabled when vaccines_enabled=False -> stays GREEN
    risk_g, _, _, _, action_g, _ = compute_child_risk_objects(
        child=child,
        measurements=[normal_meas],
        thr_rows=[],
        closed_dates=set(),
        att_rows=[],
        overdue_vaccines=2,
        recent_illnesses=[],
        asof=asof,
        vaccines_enabled=False,
    )
    assert "MISSED_VACCINE" not in risk_g.l2_flags
    assert risk_g.tier == "GREEN"
    assert action_g is None


@pytest.fixture()
def vaccine_client():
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
                    child_id="chd_vacc_1",
                    household_id="hh_3_1",
                    ward_id="ward_3",
                    name="Aarav",
                    dob=date(2026, 8, 1),  # ~75 days old on 2026-10-15: birth doses OVERDUE, 6w DUE
                    sex="M",
                    lbw=False,
                    is_scripted=False,
                    is_practice=False,
                    client_uuid=str(uuid.uuid4()),
                    updated_at=now_utc,
                    version=1,
                ),
                Measurement(
                    meas_id="meas_vacc_1",
                    child_id="chd_vacc_1",
                    ward_id="ward_3",
                    date=date(2026, 10, 15),
                    measured_at=now_utc,
                    age_days=75,
                    weight_kg=5.6,
                    len_ht_cm=58.5,
                    meas_type="LENGTH",
                    oedema=False,
                    z_wfh=0.0,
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
        yield client, TestingSessionLocal
    fastapi_app.dependency_overrides.clear()


def _login(client: TestClient, user_id: str) -> str:
    resp = client.post("/api/v1/auth/login", json={"user_id": user_id, "pin": "1234"})
    assert resp.status_code == 200, resp.text
    return resp.json()["access_token"]


def test_vaccines_api_get_mark_idempotent_and_feature_flag(
    vaccine_client,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, SessionLocal = vaccine_client
    aww3_headers = {"Authorization": f"Bearer {_login(client, 'usr_aww_3')}"}
    aww4_headers = {"Authorization": f"Bearer {_login(client, 'usr_aww_4')}"}

    # Cross-ward RBAC
    assert client.get("/api/v1/child/chd_vacc_1/vaccines?asof=2026-10-15", headers=aww4_headers).status_code == 403

    # Feature flag disabled -> 404 feature_disabled
    monkeypatch.setenv("FEATURE_VACCINES", "false")
    r_off = client.get("/api/v1/child/chd_vacc_1/vaccines?asof=2026-10-15", headers=aww3_headers)
    assert r_off.status_code == 404
    assert r_off.json()["detail"]["code"] == "feature_disabled"

    monkeypatch.setenv("FEATURE_VACCINES", "true")
    r_get = client.get("/api/v1/child/chd_vacc_1/vaccines?asof=2026-10-15", headers=aww3_headers)
    assert r_get.status_code == 200, r_get.text
    body = r_get.json()
    assert body["overdue_count"] >= 1
    assert body["referral_prompt_hi"] is not None
    statuses = {s["dose_code"]: s["status"] for s in body["schedule"]}
    assert statuses["BCG"] == "OVERDUE"
    assert statuses["OPV-1"] == "DUE"

    # Mark BCG given (idempotent twice)
    for _ in range(2):
        r_mark = client.post(
            "/api/v1/child/chd_vacc_1/vaccines",
            headers=aww3_headers,
            json={
                "vaccine": "BCG",
                "given": "2026-08-05",
                "status": "GIVEN",
                "source": "CARD",
                "asof": "2026-10-15",
            },
        )
        assert r_mark.status_code == 200, r_mark.text
        mbody = r_mark.json()
        assert {s["dose_code"]: s["status"] for s in mbody["schedule"]}["BCG"] == "GIVEN"
        assert mbody["risk_tier"] in {"GREEN", "YELLOW"}

    with SessionLocal() as db:
        rows = db.query(Immunisation).filter(Immunisation.child_id == "chd_vacc_1", Immunisation.vaccine == "BCG").all()
        assert len(rows) == 1
        assert rows[0].source == "CARD"
        assert rows[0].recorded_by == "usr_aww_3"
