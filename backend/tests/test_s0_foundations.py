"""Tests for S0: Cross-Cutting Foundations (thresholds, feature flags, enums)."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from app.models.enums import (
    DqEventType,
    GpsStatus,
    ImmunisationStatus,
    L2Flag,
    MuacBand,
    ReadinessState,
    ThrMissReason,
)
from app.services.features import is_feature_enabled, load_feature_flags
from app.services.thresholds import load_thresholds

PROJECT_ROOT = Path(__file__).resolve().parents[2]
ENUMS_PATH = PROJECT_ROOT / "content" / "enums.json"


def test_thresholds_yaml_loads_and_validates() -> None:
    cfg = load_thresholds()
    assert cfg.gps.radius_m == 150
    assert cfg.thr.stockout_bottleneck_rate == 0.25
    assert cfg.forecast.min_points == 3
    assert cfg.forecast.min_span_days == 28
    assert cfg.lethargy.lookback_days == 7
    assert cfg.lethargy.muac_danger_cm == 12.5
    assert cfg.vaccine.grace_days == 14
    assert cfg.dq.heaping_min_n == 20
    assert cfg.dq.heaping_share_max == 0.40


def test_feature_flags_json_and_env_override(monkeypatch: pytest.MonkeyPatch) -> None:
    flags = load_feature_flags()
    for key in ("vhsnd", "vaccines", "gps", "readiness", "dq_audit", "thr_view", "forecast", "lethargy", "muac_band"):
        assert key in flags

    assert is_feature_enabled("vaccines") is True
    assert is_feature_enabled("muac_band") is False

    monkeypatch.setenv("FEATURE_MUAC_BAND", "true")
    assert is_feature_enabled("muac_band") is True


def test_enums_json_matches_python_enums() -> None:
    assert ENUMS_PATH.exists()
    data = json.loads(ENUMS_PATH.read_text(encoding="utf-8"))

    assert set(data["vaccine_status"].keys()) == {"GIVEN", "DUE", "OVERDUE", "UPCOMING", "UNKNOWN"}
    for status in data["vaccine_status"]:
        assert ImmunisationStatus(status)

    assert set(data["gps_status"].keys()) == {"VERIFIED", "NEAR", "UNVERIFIED"}
    for gps in data["gps_status"]:
        assert GpsStatus(gps)

    assert set(data["readiness_status"].keys()) == {e.value for e in ReadinessState}
    assert set(data["dq_event_type"]) == {e.value for e in DqEventType}
    assert set(data["dq_resolution_status"]) == {"re-measured", "confirmed", "device issue"}
    assert set(data["thr_miss_reason"].keys()) == {e.value for e in ThrMissReason}
    assert [a["label_hi"] for a in data["activity_state"]] == ["सक्रिय", "कम सक्रिय", "सुस्त"]
    assert set(data["l2_flags"]) == {e.value for e in L2Flag}
    assert "LETHARGIC_TODAY" in data["reason_codes"]
    assert set(data["muac_band"].keys()) == {e.value for e in MuacBand}
