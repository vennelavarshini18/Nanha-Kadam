"""F11: Recency-weighted linear trajectory forecast (informational only)."""

from __future__ import annotations

import math
from dataclasses import dataclass
from datetime import date
from typing import Optional

from app.services.thresholds import ThresholdsConfig, load_thresholds


@dataclass
class ForecastResult:
    target: str  # "MAM" or "SAM"
    weeks_low: int
    weeks_high: int
    n_points: int


def compute_z_forecast(
    z_points: list[tuple[date, float]],
    asof: date,
    cfg: Optional[ThresholdsConfig] = None,
) -> Optional[ForecastResult]:
    """Fit recency-weighted linear trend to clean z_wfh points; return None if not declining."""
    thresholds = cfg or load_thresholds()
    f_cfg = thresholds.forecast

    pts = [
        (dt, float(z))
        for dt, z in z_points
        if dt <= asof and (asof - dt).days <= f_cfg.lookback_days and math.isfinite(z)
    ]
    pts.sort(key=lambda p: p[0])

    if len(pts) < f_cfg.min_points:
        return None
    span_days = (pts[-1][0] - pts[0][0]).days
    if span_days < f_cfg.min_span_days:
        return None

    t_vals = [float((dt - asof).days) for dt, _ in pts]
    z_vals = [z for _, z in pts]
    weights = [0.5 ** ((-t) / float(f_cfg.half_life_days)) for t in t_vals]

    w_sum = sum(weights)
    if w_sum <= 0:
        return None
    t_bar = sum(w * t for w, t in zip(weights, t_vals)) / w_sum
    z_bar = sum(w * z for w, z in zip(weights, z_vals)) / w_sum

    s_tt = sum(w * (t - t_bar) ** 2 for w, t in zip(weights, t_vals))
    if s_tt <= 1e-12:
        return None

    slope = sum(w * (t - t_bar) * (z - z_bar) for w, t, z in zip(weights, t_vals, z_vals)) / s_tt
    intercept = z_bar - slope * t_bar

    if slope >= -(f_cfg.z_noise_floor / 28.0):
        return None

    if intercept > -2.0:
        target_name, threshold_z = "MAM", -2.0
    elif intercept > -3.0:
        target_name, threshold_z = "SAM", -3.0
    else:
        return None

    weeks_mid = (threshold_z - intercept) / (slope * 7.0)
    if weeks_mid <= 0 or weeks_mid > f_cfg.max_weeks:
        return None

    rss = sum(
        w * (z - (intercept + slope * t)) ** 2
        for w, t, z in zip(weights, t_vals, z_vals)
    )
    dof = max(1, len(pts) - 2)
    se_slope = math.sqrt(max(0.0, (rss / dof) / s_tt))

    slope_steep = min(-1e-6, slope - se_slope)
    weeks_lo_raw = (threshold_z - intercept) / (slope_steep * 7.0)

    slope_gentle = slope + se_slope
    if slope_gentle < -1e-6:
        weeks_hi_raw = (threshold_z - intercept) / (slope_gentle * 7.0)
    else:
        weeks_hi_raw = weeks_mid * 1.35

    lo = max(1, min(f_cfg.max_weeks, int(math.floor(weeks_lo_raw))))
    hi = max(lo, min(f_cfg.max_weeks, int(math.ceil(weeks_hi_raw))))

    return ForecastResult(
        target=target_name,
        weeks_low=lo,
        weeks_high=hi,
        n_points=len(pts),
    )
