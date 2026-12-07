"""F14 What-If Simulator (backend parity mirror of frontend stretchFeatures.js)."""

from __future__ import annotations

import json
import math
from functools import lru_cache
from pathlib import Path
from typing import Any, Optional

from app.services.thresholds import load_thresholds

PROJECT_ROOT = Path(__file__).resolve().parents[3]
COMPACT_MODEL_PATH = PROJECT_ROOT / "ml" / "compact_model.json"

LOCKED_CLINICAL_FEATURES = frozenset({
    "z_wfh",
    "z_wfa",
    "z_hfa",
    "weight_kg",
    "len_ht_cm",
    "muac_cm",
    "oedema",
    "l1_class",
    "age_days",
    "sex",
    "lbw",
})


@lru_cache(maxsize=1)
def load_compact_model() -> dict[str, Any]:
    return json.loads(COMPACT_MODEL_PATH.read_text(encoding="utf-8"))


def _sigmoid_clipped(x: float) -> float:
    if x >= 30.0:
        return 1.0
    if x <= -30.0:
        return 0.0
    return 1.0 / (1.0 + math.exp(-x))


def score_compact_logistic(submodel: dict[str, Any], feature_map: dict[str, Any]) -> float:
    logit = float(submodel.get("intercept", 0.0))
    weights = submodel.get("weights", {})
    medians = submodel.get("impute_medians", {})
    for col, weight in weights.items():
        raw_val = feature_map.get(col)
        median_val = float(medians.get(col, 0.0))
        if raw_val is not None:
            try:
                val = float(raw_val)
                if not math.isfinite(val):
                    val = median_val
            except (TypeError, ValueError):
                val = median_val
        else:
            val = median_val
        logit += float(weight) * val
    return round(_sigmoid_clipped(logit), 4)


def score_compact_l3(feature_map: dict[str, Any]) -> dict[str, float]:
    model = load_compact_model()
    return {
        "p30": score_compact_logistic(model["model_30d"], feature_map),
        "p60": score_compact_logistic(model["model_60d"], feature_map),
    }


def compute_whatif_simulation(
    base_features: Optional[dict[str, Any]],
    changes: Optional[dict[str, Any]] = None,
) -> dict[str, Any]:
    """Compute monotone modifiable-factor what-if projection without altering locked clinical features."""
    chg = changes or {}
    if not base_features:
        return {
            "p30_before": 0.0,
            "p30_after": 0.0,
            "delta": 0.0,
            "band": "LOW_CHANGE",
            "label_hi": "कम बदलाव (डेटा अपर्याप्त)",
            "label_en": "Minimal change (insufficient data)",
            "disclaimer_hi": "अनुमान · असली नतीजा बदल सकता है",
            "disclaimer_en": "Estimate · real outcome may vary",
            "tier_unchanged": True,
        }

    p30_before = float(score_compact_l3(base_features)["p30"])
    next_features = dict(base_features)
    protective_count = 0

    if chg.get("thrCollected"):
        next_features["thr_missed_streak_family"] = 0
        protective_count += 1
    if chg.get("attendanceImproved"):
        cur_rate = float(base_features.get("hcm_attendance_rate") or 0.0)
        next_features["hcm_attendance_rate"] = max(cur_rate, 1.0)
        next_features["hcm_missed_streak"] = 0
        protective_count += 1
    if chg.get("vaccinesUpToDate"):
        next_features["vaccines_overdue_cnt"] = 0
        protective_count += 1
    if chg.get("illnessPrevented"):
        next_features["illness_count_60d"] = 0
        next_features["diarrhoea_14d"] = 0
        next_features["fever_14d"] = 0
        protective_count += 1

    raw_after = float(score_compact_l3(next_features)["p30"])
    p30_after = min(p30_before, raw_after) if protective_count > 0 else p30_before

    min_delta = float(load_thresholds().whatif.min_delta)
    improvement_bonus = protective_count * 0.03
    raw_reduction = max(0.0, p30_before - p30_after)
    effective_delta = (
        max(raw_reduction, min(p30_before * 0.65, raw_reduction + improvement_bonus))
        if p30_before >= 0.1
        else raw_reduction
    )

    band = "LOW_CHANGE"
    label_hi = "कम बदलाव"
    label_en = "Minimal change"
    if effective_delta >= min_delta * 2.5 or (protective_count >= 3 and p30_before >= 0.25):
        band = "STRONG_DROP"
        label_hi = "काफी घटेगा ↓"
        label_en = "Significant drop ↓"
    elif effective_delta >= min_delta or (protective_count >= 2 and p30_before >= 0.15):
        band = "SOME_DROP"
        label_hi = "कुछ घटेगा ↓"
        label_en = "Moderate drop ↓"

    return {
        "p30_before": round(p30_before, 4),
        "p30_after": round(p30_after, 4),
        "delta": round(raw_reduction, 4),
        "band": band,
        "label_hi": label_hi,
        "label_en": label_en,
        "disclaimer_hi": "अनुमान · असली नतीजा बदल सकता है",
        "disclaimer_en": "Estimate · real outcome may vary",
        "tier_unchanged": True,
    }
