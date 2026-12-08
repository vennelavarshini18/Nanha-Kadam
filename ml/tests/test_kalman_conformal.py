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


def test_all_golden_contracts_match_python() -> None:
    import sys
    from datetime import date

    for p in (REPO_ROOT, REPO_ROOT / "backend"):
        if str(p) not in sys.path:
            sys.path.insert(0, str(p))

    from app.models.core import Attendance, Child, Illness, Measurement, Thr
    from app.services.forecast import compute_z_forecast
    from app.services.risk_engine import (
        apply_muac_band_fallback,
        apply_recovery_hysteresis,
        compute_child_risk_objects,
        merge_layered_tier,
    )
    from app.services.vaccines import vaccine_status
    from app.services.whatif import LOCKED_CLINICAL_FEATURES, compute_whatif_simulation
    from datagen.who_zscore import MONTH_DAYS, classify_l1, normalize_len_ht, z_wfh

    golden_dir = REPO_ROOT / "contract-tests/golden"
    expected_suites = [
        "kalman.json",
        "l1_classify.json",
        "l2_flags.json",
        "merge_tier.json",
        "recovery_hysteresis.json",
        "forecast.json",
        "vaccine_status.json",
        "whatif.json",
    ]
    for fname in expected_suites:
        fpath = golden_dir / fname
        assert fpath.exists(), f"Missing golden file: {fname}"
        vectors = json.loads(fpath.read_text(encoding="utf-8"))
        assert len(vectors) > 0, f"Empty golden file: {fname}"

        for vec in vectors:
            inp = vec["input"]
            exp = vec["expected"]
            if fname == "kalman.json":
                assert kalman_trajectory(inp["dates_days"], inp["z_obs"]) == exp
            elif fname == "l1_classify.json":
                adj_cm, canon_type = normalize_len_ht(inp["len_ht_cm"], inp["age_days"], inp["meas_type"])
                zw = round(z_wfh(inp["weight_kg"], inp["len_ht_cm"], inp["sex"], inp["age_days"], inp["meas_type"]), 4)
                age_m = inp["age_days"] / MONTH_DAYS
                l1 = apply_muac_band_fallback(
                    classify_l1(zw, inp["muac_cm"], inp["oedema"], age_m),
                    inp["muac_cm"],
                    inp["muac_band"],
                    age_m,
                    muac_band_enabled=inp["muac_band_enabled"],
                )
                assert round(adj_cm, 2) == exp["adjusted_cm"]
                assert canon_type == exp["canonical_type"]
                assert zw == exp["z_wfh"]
                assert l1 == exp["l1_class"]
            elif fname == "l2_flags.json":
                asof = date.fromisoformat(inp["asof"])
                c_in = inp["child"]
                dob = date.fromisoformat(c_in["dob"])
                child = Child(
                    child_id=c_in["child_id"],
                    household_id="hh_1",
                    ward_id="ward_3",
                    dob=dob,
                    sex=c_in["sex"],
                    lbw=c_in.get("lbw", False),
                )
                meas_rows = [
                    Measurement(
                        meas_id=f"m_{i}",
                        child_id=child.child_id,
                        ward_id="ward_3",
                        date=date.fromisoformat(m["date"]),
                        age_days=(date.fromisoformat(m["date"]) - dob).days,
                        weight_kg=m["weight_kg"],
                        len_ht_cm=m["len_ht_cm"],
                        meas_type="HEIGHT",
                        muac_cm=m.get("muac_cm"),
                        oedema=m.get("oedema", False),
                        z_wfh=m["z_wfh"],
                        l1_class="NORMAL",
                    )
                    for i, m in enumerate(inp.get("measurements", []))
                ]
                thr_rows = [
                    Thr(
                        child_id=child.child_id,
                        period=t["period"],
                        ward_id="ward_3",
                        entitled=True,
                        collected=t.get("collected", False),
                        collected_on=date.fromisoformat(t["collected_on"]) if t.get("collected_on") else None,
                        miss_reason=t.get("miss_reason"),
                    )
                    for t in inp.get("thr", [])
                ]
                closed = {date.fromisoformat(c["date"]) for c in inp.get("centreDays", []) if not c.get("open", True)}
                att_rows = [
                    Attendance(
                        child_id=child.child_id,
                        date=date.fromisoformat(a["date"]),
                        present=a.get("present", True),
                        hcm_taken=a.get("present", True),
                        lethargic=a.get("lethargic", False),
                    )
                    for a in inp.get("attendance", [])
                ]
                ill_rows = [
                    Illness(
                        ill_id=f"ill_{i}",
                        child_id=child.child_id,
                        ward_id="ward_3",
                        start=date.fromisoformat(il["start"]),
                        type=il["type"],
                        severity="MODERATE",
                    )
                    for i, il in enumerate(inp.get("illness", []))
                ]
                rk, *_ = compute_child_risk_objects(
                    child,
                    meas_rows,
                    thr_rows,
                    closed,
                    att_rows,
                    0,
                    ill_rows,
                    asof,
                    vaccines_enabled=False,
                    lethargy_enabled=True,
                )
                if "has_silent_dropoff" in exp:
                    assert ("SILENT_DROPOFF" in rk.l2_flags) is exp["has_silent_dropoff"]
                if "has_hcm_dropoff" in exp:
                    assert ("HCM_DROPOFF" in rk.l2_flags) is exp["has_hcm_dropoff"]
                if "l2_flags" in exp:
                    assert list(rk.l2_flags) == exp["l2_flags"]
                assert rk.tier == exp["tier"]
            elif fname == "merge_tier.json":
                assert (
                    merge_layered_tier(
                        inp["l1_class"],
                        inp.get("l2_flags", []),
                        inp.get("p30", 0.0),
                        inp.get("p60", 0.0),
                    )
                    == exp["tier"]
                )
            elif fname == "recovery_hysteresis.json":
                recovery_messages = json.loads((REPO_ROOT / "content/recovery_messages.json").read_text(encoding="utf-8"))
                reason = exp["reason"]
                assert apply_recovery_hysteresis(**inp) == {
                    "tier": exp["tier"], "tierTransition": exp["tierTransition"], "trigger": exp["trigger"],
                    "recoveryGateReason": recovery_messages[reason] if reason else None,
                }, vec["id"]
            elif fname == "forecast.json":
                raw_pts = inp["measurements"]
                latest_flagged = bool(raw_pts[-1]["dq_flagged"]) if raw_pts else False
                clean_pts = [(date.fromisoformat(m["date"]), m["z_wfh"]) for m in raw_pts if not m["dq_flagged"]]
                fc = None if latest_flagged else compute_z_forecast(clean_pts, date.fromisoformat(inp["asof"]))
                got_fc = (
                    {
                        "target": fc.target,
                        "weeksLow": fc.weeks_low,
                        "weeksHigh": fc.weeks_high,
                        "nPoints": fc.n_points,
                    }
                    if fc is not None
                    else None
                )
                assert got_fc == exp["forecast"]
            elif fname == "vaccine_status.json":
                st = vaccine_status(
                    dob=date.fromisoformat(inp["dob"]),
                    dose=inp["dose"],
                    given_on=date.fromisoformat(inp["givenOn"]) if inp["givenOn"] else None,
                    source=inp["source"],
                    asof=date.fromisoformat(inp["asof"]),
                    grace_days=inp["graceDays"],
                )
                assert st == exp["status"]
            elif fname == "whatif.json":
                got_wi = compute_whatif_simulation(inp["features"], inp["changes"])
                assert got_wi == exp
                assert got_wi["p30_after"] <= got_wi["p30_before"]
                assert got_wi["tier_unchanged"] is True
                assert {"z_wfh", "muac_cm", "oedema"} <= LOCKED_CLINICAL_FEATURES
