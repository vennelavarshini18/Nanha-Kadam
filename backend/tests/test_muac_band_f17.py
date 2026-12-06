"""Tests for F17: MUAC Band Tap (L1 fallback, L0 conflict check, and feature flag)."""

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
from app.models.core import Child, Household, Measurement, User, Ward
from app.services.auth import get_db
from app.services.risk_engine import apply_muac_band_fallback


def test_muac_band_l1_fallback_and_non_override() -> None:
    # Missing muac_cm -> coarse fallback when enabled
    assert apply_muac_band_fallback("NORMAL", None, "RED", 12.0, muac_band_enabled=True) == "SAM"
    assert apply_muac_band_fallback("NORMAL", None, "YELLOW", 12.0, muac_band_enabled=True) == "MAM"
    assert apply_muac_band_fallback("SAM", None, "YELLOW", 12.0, muac_band_enabled=True) == "SAM"
    assert apply_muac_band_fallback("NORMAL", None, "GREEN", 12.0, muac_band_enabled=True) == "NORMAL"

    # Never overrides measured muac_cm
    assert apply_muac_band_fallback("NORMAL", 13.5, "RED", 12.0, muac_band_enabled=True) == "NORMAL"

    # Disabled when flag is off
    assert apply_muac_band_fallback("NORMAL", None, "RED", 12.0, muac_band_enabled=False) == "NORMAL"


@pytest.fixture()
def muac_client():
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
                    child_id="chd_muac_1",
                    household_id="hh_3_1",
                    ward_id="ward_3",
                    name="Meera",
                    dob=date(2025, 8, 1),
                    sex="F",
                    lbw=False,
                    is_scripted=False,
                    is_practice=False,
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


def test_muac_band_conflict_and_persistence(
    muac_client,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, SessionLocal = muac_client
    headers = {"Authorization": f"Bearer {_login(client, 'usr_aww_3')}"}

    monkeypatch.setenv("FEATURE_MUAC_BAND", "true")

    # 1. Conflict: muac_cm=13.5 (GREEN) with muac_band=RED -> 422 MUAC_BAND_CONFLICT
    r_conf = client.post(
        "/api/v1/measurements",
        headers=headers,
        json={
            "meas_id": "meas_mb_conf",
            "child_id": "chd_muac_1",
            "date": "2026-10-15",
            "age_days": 440,
            "weight_kg": 9.2,
            "len_ht_cm": 76.0,
            "meas_type": "LENGTH",
            "muac_cm": 13.5,
            "muac_band": "RED",
        },
    )
    assert r_conf.status_code == 422
    assert "MUAC_BAND_CONFLICT" in r_conf.json()["detail"]["flags"]

    # 2. Agreeing muac_cm=13.5 and muac_band=GREEN -> 201 Created
    r_ok = client.post(
        "/api/v1/measurements",
        headers=headers,
        json={
            "meas_id": "meas_mb_ok",
            "child_id": "chd_muac_1",
            "date": "2026-10-15",
            "age_days": 440,
            "weight_kg": 9.2,
            "len_ht_cm": 76.0,
            "meas_type": "LENGTH",
            "muac_cm": 13.5,
            "muac_band": "GREEN",
        },
    )
    assert r_ok.status_code == 201, r_ok.text
    assert r_ok.json()["muac_band"] == "GREEN"

    # 3. Band-only RED without muac_cm -> requires confirm, then persists & scores SAM
    r_red_prompt = client.post(
        "/api/v1/measurements",
        headers=headers,
        json={
            "meas_id": "meas_mb_red",
            "child_id": "chd_muac_1",
            "date": "2026-10-16",
            "age_days": 441,
            "weight_kg": 9.2,
            "len_ht_cm": 76.0,
            "meas_type": "LENGTH",
            "muac_band": "RED",
            "confirm_override": False,
        },
    )
    assert r_red_prompt.status_code == 422
    assert "MUAC_BAND_RED_CONFIRM" in r_red_prompt.json()["detail"]["flags"]

    r_red_ok = client.post(
        "/api/v1/measurements",
        headers=headers,
        json={
            "meas_id": "meas_mb_red",
            "child_id": "chd_muac_1",
            "date": "2026-10-16",
            "age_days": 441,
            "weight_kg": 9.2,
            "len_ht_cm": 76.0,
            "meas_type": "LENGTH",
            "muac_band": "RED",
            "confirm_override": True,
        },
    )
    assert r_red_ok.status_code == 201, r_red_ok.text
    with SessionLocal() as db:
        m = db.get(Measurement, "meas_mb_red")
        assert m is not None
        assert m.muac_band == "RED"
        assert m.l1_class == "SAM"
        assert m.tier == "RED"
