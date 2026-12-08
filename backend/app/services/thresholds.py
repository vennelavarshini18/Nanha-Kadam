"""Loader and validator for config/thresholds.yaml."""

from __future__ import annotations

import json
from functools import lru_cache
from pathlib import Path
from typing import Any, Optional

from pydantic import BaseModel, Field

PROJECT_ROOT = Path(__file__).resolve().parents[3]
THRESHOLDS_PATH = PROJECT_ROOT / "config" / "thresholds.yaml"


@lru_cache(maxsize=1)
def load_recovery_thresholds() -> dict[str, float]:
    return json.loads((PROJECT_ROOT / "config" / "recovery_thresholds.json").read_text(encoding="utf-8"))


class ClusterThresholds(BaseModel):
    rate_min: float = 0.15
    n_min: int = 5
    baseline_weeks: int = 8
    baseline_multiplier: float = 1.5
    co_signal_min: int = 3
    clear_rate: float = 0.12
    clear_weeks: int = 2


class DqThresholds(BaseModel):
    heaping_min_n: int = 20
    heaping_share_max: float = 0.40
    bulk_entry_window_s: int = 60
    bulk_entry_min: int = 6
    backfill_gap_days: int = 3
    coaching_min_children: int = 3
    min_measurements_for_rate: int = 20


class ForecastThresholds(BaseModel):
    min_points: int = 3
    min_span_days: int = 28
    lookback_days: int = 120
    half_life_days: int = 60
    max_weeks: int = 12
    z_noise_floor: float = 0.15


class GpsThresholds(BaseModel):
    radius_m: int = 150
    max_accuracy_m: int = 150
    timeout_s: int = 5
    same_household_window_min: int = 30


class ImpactThresholds(BaseModel):
    min_clean_measurements: int = 2
    min_days_between: int = 21


class ReadinessThresholds(BaseModel):
    dq_flag_rate_support: float = 0.10
    training_due_days: int = 30
    inactivity_days: int = 14


class ThrThresholds(BaseModel):
    stockout_bottleneck_rate: float = 0.25
    consecutive_short_deliveries: int = 2


class LethargyThresholds(BaseModel):
    lookback_days: int = 7
    min_count_alone: int = 2
    muac_danger_cm: float = 12.5


class VaccineThresholds(BaseModel):
    grace_days: int = 14


class WhatIfThresholds(BaseModel):
    min_delta: float = 0.05


class RouteThresholds(BaseModel):
    max_visits: int = 8
    walk_speed_kmh: float = 4.0


class PoochhiyeThresholds(BaseModel):
    similarity_gate: float = 0.42
    max_snippets: int = 2


class ThresholdsConfig(BaseModel):
    cluster: ClusterThresholds = Field(default_factory=ClusterThresholds)
    dq: DqThresholds = Field(default_factory=DqThresholds)
    forecast: ForecastThresholds = Field(default_factory=ForecastThresholds)
    gps: GpsThresholds = Field(default_factory=GpsThresholds)
    impact: ImpactThresholds = Field(default_factory=ImpactThresholds)
    readiness: ReadinessThresholds = Field(default_factory=ReadinessThresholds)
    thr: ThrThresholds = Field(default_factory=ThrThresholds)
    lethargy: LethargyThresholds = Field(default_factory=LethargyThresholds)
    vaccine: VaccineThresholds = Field(default_factory=VaccineThresholds)
    whatif: WhatIfThresholds = Field(default_factory=WhatIfThresholds)
    route: RouteThresholds = Field(default_factory=RouteThresholds)
    poochhiye: PoochhiyeThresholds = Field(default_factory=PoochhiyeThresholds)


def _parse_scalar(raw: str) -> Any:
    val = raw.strip()
    if val.lower() in {"true", "yes"}:
        return True
    if val.lower() in {"false", "no"}:
        return False
    try:
        if "." in val:
            return float(val)
        return int(val)
    except ValueError:
        return val.strip("'\"")


def _parse_simple_yaml(text: str) -> dict[str, Any]:
    """Parse two-level key/value YAML without external dependencies."""
    data: dict[str, Any] = {}
    current_section: Optional[str] = None
    for raw_line in text.splitlines():
        line = raw_line.split("#", 1)[0].rstrip()
        if not line.strip():
            continue
        indent = len(line) - len(line.lstrip(" "))
        key, _, rest = line.strip().partition(":")
        key = key.strip()
        val = rest.strip()
        if indent == 0:
            if val == "":
                data[key] = {}
                current_section = key
            else:
                data[key] = _parse_scalar(val)
                current_section = None
        elif current_section is not None and isinstance(data.get(current_section), dict):
            data[current_section][key] = _parse_scalar(val)
    return data


@lru_cache(maxsize=1)
def load_thresholds(path: Path = THRESHOLDS_PATH) -> ThresholdsConfig:
    if not path.exists():
        return ThresholdsConfig()
    text = path.read_text(encoding="utf-8")
    try:
        import yaml  # type: ignore

        raw = yaml.safe_load(text) or {}
    except ImportError:
        raw = _parse_simple_yaml(text)
    return ThresholdsConfig.model_validate(raw)
