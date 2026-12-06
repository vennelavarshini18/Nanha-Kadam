from __future__ import annotations

import json
from pathlib import Path
import sys

REPO_ROOT = Path(__file__).resolve().parents[2]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from ml.kalman_growth import (  # noqa: E402
    calibrate_split_conformal,
    conformal_interval,
    kalman_trajectory,
)


def test_kalman_declining_and_flatline_and_recovering() -> None:
    dec = kalman_trajectory([0, 30, 60, 90], [-0.9, -1.2, -1.5, -1.8])
    assert dec["velocity_per_day"] < -0.002
    assert dec["flatline_prob"] > 0.7
    assert dec["forecast"] is not None
    assert dec["forecast"]["target"] == "MAM"
    assert 1 <= dec["forecast"]["weeks_low"] <= dec["forecast"]["weeks_high"] <= 12

    flat = kalman_trajectory([0, 30, 60, 90], [-1.4, -1.45, -1.42, -1.44])
    assert abs(flat["z_filtered"] - (-1.43)) < 0.1
    assert flat["forecast"] is None

    rec = kalman_trajectory([0, 30, 60], [-1.8, -1.5, -1.2])
    assert rec["velocity_per_day"] > 0.0
    assert rec["flatline_prob"] < 0.2
    assert rec["forecast"] is None


def test_split_conformal_calibration_and_coverage() -> None:
    meta = calibrate_split_conformal(
        REPO_ROOT / "ml/features.parquet",
        REPO_ROOT / "ml/compact_model.json",
        alpha=0.1,
        cal_size=500,
        seed=42,
    )
    assert meta["cal_n"] == 500
    assert 0.0 < meta["q_30d"] < 1.0
    assert 0.0 < meta["q_60d"] < 1.0
    assert meta["test_coverage_30d"] >= 0.88
    assert meta["test_coverage_60d"] >= 0.88

    lo, hi = conformal_interval(0.15, meta["q_30d"])
    assert 0.0 <= lo <= 0.15 <= hi <= 1.0


def test_golden_contract_matches_python() -> None:
    golden_path = REPO_ROOT / "contract-tests/golden/kalman.json"
    assert golden_path.exists()
    with golden_path.open("r", encoding="utf-8") as f:
        golden = json.load(f)

    assert len(golden) == 4
    for case in golden:
        actual = kalman_trajectory(case["input"]["dates_days"], case["input"]["z_obs"])
        assert actual == case["expected"]
