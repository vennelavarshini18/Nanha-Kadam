"""Tests for F11: Trajectory Forecast (unit tests, dirty-point exclusion, tier invariance)."""

from __future__ import annotations

from datetime import date, datetime, timezone
import uuid

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.db.base import Base
import app.models  # noqa: F401
from app.models.core import Child, Household, Measurement, MeasurementAudit, User, Ward
from app.models.derived import DqEvent
from app.services.forecast import compute_z_forecast
from app.services.risk_engine import evaluate_child_risk


def test_forecast_gates_and_trends() -> None:
    asof = date(2026, 10, 15)

    # 1. Fewer than 3 points -> None
    assert compute_z_forecast([(date(2026, 9, 1), -0.8), (date(2026, 10, 15), -1.4)], asof) is None

    # 2. Span < 28 days -> None
    assert (
        compute_z_forecast(
            [
                (date(2026, 9, 25), -0.8),
                (date(2026, 10, 5), -1.1),
                (date(2026, 10, 15), -1.4),
            ],
            asof,
        )
        is None
    )

    # 3. Improving or flat trend -> None
    assert (
        compute_z_forecast(
            [
                (date(2026, 8, 15), -1.5),
                (date(2026, 9, 15), -1.2),
                (date(2026, 10, 15), -0.9),
            ],
            asof,
        )
        is None
    )
    assert (
        compute_z_forecast(
            [
                (date(2026, 8, 15), -1.2),
                (date(2026, 9, 15), -1.21),
                (date(2026, 10, 15), -1.22),
            ],
            asof,
        )
        is None
    )

    # 4. Declining trend toward MAM (-2.0)
    fc_mam = compute_z_forecast(
        [
            (date(2026, 8, 15), -0.5),
            (date(2026, 9, 15), -1.0),
            (date(2026, 10, 15), -1.5),
        ],
        asof,
    )
    assert fc_mam is not None
    assert fc_mam.target == "MAM"
    assert 1 <= fc_mam.weeks_low <= fc_mam.weeks_high <= 12

    # 5. Declining trend toward SAM (-3.0) when currently between -2.0 and -3.0
    fc_sam = compute_z_forecast(
        [
            (date(2026, 8, 15), -1.8),
            (date(2026, 9, 15), -2.2),
            (date(2026, 10, 15), -2.5),
        ],
        asof,
    )
    assert fc_sam is not None
    assert fc_sam.target == "SAM"
    assert 1 <= fc_sam.weeks_low <= fc_sam.weeks_high <= 12

    # 6. Already below -3.0 -> None
    assert (
        compute_z_forecast(
            [
                (date(2026, 8, 15), -2.5),
                (date(2026, 9, 15), -2.9),
                (date(2026, 10, 15), -3.2),
            ],
            asof,
        )
        is None
    )


def test_forecast_excludes_dirty_points_and_never_changes_tier(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    engine = create_engine(
        "sqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    TestingSessionLocal = sessionmaker(bind=engine, autoflush=False, autocommit=False)
    Base.metadata.create_all(bind=engine)

    now_utc = datetime(2026, 10, 15, 9, 0, tzinfo=timezone.utc)
    asof = date(2026, 10, 15)

    with TestingSessionLocal() as db:
        db.add_all(
            [
                Ward(ward_id="ward_3", village_id="vil_1", ward_no=3, name="Ward 3", is_hero=True, aww_user_id="usr_aww_3"),
                User(user_id="usr_aww_3", role="AWW", ward_id="ward_3", name="AWW 3", training_status="COMPLETED", badge_on=True),
                Household(household_id="hh_3_1", ward_id="ward_3", wealth_q=2, migrant_flag=False),
                Child(
                    child_id="chd_fc_1",
                    household_id="hh_3_1",
                    ward_id="ward_3",
                    name="Aarav",
                    dob=date(2025, 1, 1),
                    sex="M",
                    lbw=False,
                    is_scripted=False,
                    is_practice=False,
                    client_uuid=str(uuid.uuid4()),
                    updated_at=now_utc,
                    version=1,
                ),
                # 3 clean declining points over 61 days
                Measurement(
                    meas_id="meas_fc_1",
                    child_id="chd_fc_1",
                    ward_id="ward_3",
                    date=date(2026, 8, 15),
                    measured_at=now_utc,
                    age_days=591,
                    weight_kg=9.6,
                    len_ht_cm=80.0,
                    meas_type="LENGTH",
                    z_wfh=-0.5,
                    l1_class="NORMAL",
                    client_uuid=str(uuid.uuid4()),
                    updated_at=now_utc,
                    version=1,
                ),
                Measurement(
                    meas_id="meas_fc_2",
                    child_id="chd_fc_1",
                    ward_id="ward_3",
                    date=date(2026, 9, 15),
                    measured_at=now_utc,
                    age_days=622,
                    weight_kg=9.1,
                    len_ht_cm=80.5,
                    meas_type="LENGTH",
                    z_wfh=-1.0,
                    l1_class="NORMAL",
                    client_uuid=str(uuid.uuid4()),
                    updated_at=now_utc,
                    version=1,
                ),
                Measurement(
                    meas_id="meas_fc_3",
                    child_id="chd_fc_1",
                    ward_id="ward_3",
                    date=date(2026, 10, 15),
                    measured_at=now_utc,
                    age_days=652,
                    weight_kg=8.6,
                    len_ht_cm=81.0,
                    meas_type="LENGTH",
                    z_wfh=-1.5,
                    l1_class="NORMAL",
                    client_uuid=str(uuid.uuid4()),
                    updated_at=now_utc,
                    version=1,
                ),
                # 4th dirty point (unresolved SHRINKING_HEIGHT) that must be ignored
                Measurement(
                    meas_id="meas_fc_dirty",
                    child_id="chd_fc_1",
                    ward_id="ward_3",
                    date=date(2026, 10, 14),
                    measured_at=now_utc,
                    age_days=651,
                    weight_kg=12.0,
                    len_ht_cm=60.0,
                    meas_type="LENGTH",
                    z_wfh=2.5,
                    l1_class="NORMAL",
                    client_uuid=str(uuid.uuid4()),
                    updated_at=now_utc,
                    version=1,
                ),
                DqEvent(
                    dq_id="dq_shrink_meas_fc_dirty",
                    ward_id="ward_3",
                    user_id="usr_aww_3",
                    meas_id="meas_fc_dirty",
                    type="SHRINKING_HEIGHT",
                    severity="MED",
                    source="L0",
                    detected_at=now_utc,
                    resolved=False,
                ),
            ]
        )
        db.commit()

        monkeypatch.setenv("FEATURE_FORECAST", "true")
        risk_on, _ = evaluate_child_risk(db, "chd_fc_1", asof, persist=True)
        db.commit()
        assert risk_on.forecast_weeks_low is not None
        assert risk_on.forecast_weeks_high is not None

        monkeypatch.setenv("FEATURE_FORECAST", "false")
        risk_off, _ = evaluate_child_risk(db, "chd_fc_1", asof, persist=True)
        db.commit()
        assert risk_off.forecast_weeks_low is None
        assert risk_off.forecast_weeks_high is None

        # Tier and action_code must be identical regardless of F11 flag
        assert risk_on.tier == risk_off.tier
        assert risk_on.l2_flags == risk_off.l2_flags
        assert risk_on.action_code == risk_off.action_code
