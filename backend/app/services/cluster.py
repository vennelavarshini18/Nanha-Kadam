"""EWMA control chart & micro-cluster surveillance service (ops_scope)."""

from __future__ import annotations

import math
from pathlib import Path
from statistics import median
from typing import Any, Optional

from sqlalchemy.orm import Session
import yaml

from app.models.core import Child, Risk, Ward
from app.models.derived import WardMetricsWeekly
from app.models.hero import RiskSnapshotWeekly

REPO_ROOT = Path(__file__).resolve().parents[3]
THRESHOLDS_PATH = REPO_ROOT / "config" / "thresholds.yaml"


def _load_cluster_cfg() -> dict[str, float]:
    defaults = {
        "rate_min": 0.15,
        "n_min": 5,
        "baseline_weeks": 8,
        "baseline_multiplier": 1.5,
        "co_signal_min": 3,
        "clear_rate": 0.12,
        "clear_weeks": 2,
        "ewma_lambda": 0.3,
        "ewma_L": 2.7,
        "min_measurements_for_rate": 20,
    }
    if THRESHOLDS_PATH.exists():
        data = yaml.safe_load(THRESHOLDS_PATH.read_text(encoding="utf-8")) or {}
        defaults.update(data.get("cluster", {}))
        dq = data.get("dq", {})
        if "min_measurements_for_rate" in dq:
            defaults["min_measurements_for_rate"] = dq["min_measurements_for_rate"]
    return defaults


def compute_ewma_series(rates: list[float], lam: float = 0.3, initial: Optional[float] = None) -> list[float]:
    """Compute EWMA E_t = lambda * r_t + (1 - lambda) * E_{t-1}."""
    if not rates:
        return []
    e = float(initial if initial is not None else rates[0])
    out: list[float] = []
    for r in rates:
        e = lam * float(r) + (1.0 - lam) * e
        out.append(round(e, 4))
    return out


def ewma_ucl(baseline_rate: float, n_active: int, lam: float = 0.3, L: float = 2.7) -> float:
    """Upper control limit for binomial EWMA chart."""
    p0 = max(float(baseline_rate), 0.04)
    n = max(int(n_active), 1)
    sigma_ewma = math.sqrt((p0 * (1.0 - p0) / n) * (lam / (2.0 - lam)))
    return round(p0 + L * sigma_ewma, 4)


def detect_ward_cluster(db: Session, ward_id: str, week: Optional[str] = None) -> dict[str, Any]:
    """Evaluate EWMA + rate/count cluster rules for a ward under ops_scope (excluding is_practice)."""
    cfg = _load_cluster_cfg()
    lam = float(cfg["ewma_lambda"])
    L = float(cfg["ewma_L"])

    ops_children = (
        db.query(Child)
        .filter(
            Child.ward_id == ward_id,
            Child.deleted_at.is_(None),
            Child.status.is_distinct_from("MIGRATED_OUT"),
            Child.is_practice.is_(False),
        )
        .all()
    )
    cids = [c.child_id for c in ops_children]
    n_active = len(cids)

    # Check weekly history from ward_metrics_weekly
    wm_rows = (
        db.query(WardMetricsWeekly)
        .filter(WardMetricsWeekly.ward_id == ward_id)
        .order_by(WardMetricsWeekly.week.asc())
        .all()
    )

    if week is None and wm_rows:
        week = wm_rows[-1].week
    elif week is None:
        week = "2026-W50"

    # Compute current early-drift count from Risk (ops_scope) if available, else from WardMetricsWeekly
    latest_risks = (
        db.query(Risk)
        .filter(Risk.child_id.in_(cids))
        .order_by(Risk.asof.desc())
        .all()
        if cids
        else []
    )
    seen_c: set[str] = set()
    drift_children: list[Risk] = []
    for r in latest_risks:
        if r.child_id in seen_c:
            continue
        seen_c.add(r.child_id)
        if r.tier in ("YELLOW", "RED") and (r.l1_class == "NORMAL" or len(r.l2_flags or []) > 0):
            drift_children.append(r)

    if drift_children:
        drift_n = len(drift_children)
        drift_rate = round(drift_n / max(n_active, 1), 4)
    elif wm_rows:
        target_wm = next((w for w in wm_rows if w.week == week), wm_rows[-1])
        drift_n = int(target_wm.drift_n)
        drift_rate = float(target_wm.drift_rate)
    else:
        drift_n = 0
        drift_rate = 0.0

    hist_rates = [float(w.drift_rate) for w in wm_rows if w.week != week]
    if not hist_rates:
        hist_rates = [0.05]
    baseline_rate = max(median(hist_rates[-int(cfg["baseline_weeks"]):]), 0.04)
    ewma_series = compute_ewma_series(hist_rates + [drift_rate], lam=lam, initial=baseline_rate)
    ewma_val = ewma_series[-1] if ewma_series else drift_rate
    ucl = ewma_ucl(baseline_rate, n_active, lam=lam, L=L)

    fired = bool(
        n_active >= int(cfg["min_measurements_for_rate"])
        and drift_rate >= float(cfg["rate_min"])
        and drift_n >= int(cfg["n_min"])
        and (ewma_val >= ucl or drift_rate >= float(cfg["baseline_multiplier"]) * baseline_rate)
    )

    flag_counts: dict[str, int] = {}
    for r in drift_children:
        for fl in r.l2_flags or []:
            flag_counts[fl] = flag_counts.get(fl, 0) + 1
    top_triggers = [k for k, _ in sorted(flag_counts.items(), key=lambda kv: kv[1], reverse=True)[:3]]

    return {
        "ward_id": ward_id,
        "week": week,
        "active_children": n_active,
        "drift_n": drift_n,
        "drift_rate": drift_rate,
        "drift_pct": round(drift_rate * 100.0, 1),
        "baseline_rate": round(baseline_rate, 4),
        "ewma": ewma_val,
        "ewma_ucl": ucl,
        "cluster_flag": fired,
        "top_triggers": top_triggers,
    }
