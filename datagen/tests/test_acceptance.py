"""Automated acceptance tests for Workstream 3 datasets and schemas."""

from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
import pandas as pd
import pytest

PROJECT_ROOT = Path(__file__).resolve().parents[2]
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from datagen.who_zscore import z_hfa, z_wfa, z_wfh

WHO_DIR = PROJECT_ROOT / "data" / "reference" / "who"
VILLAGE_DIR = PROJECT_ROOT / "data" / "synth" / "village"
TRAIN_DIR = PROJECT_ROOT / "data" / "synth" / "train"
TEST_DIR = PROJECT_ROOT / "data" / "synth" / "test"
TRUTH_PATH = PROJECT_ROOT / "data" / "synth" / "hidden_truth" / "truth.parquet"
ERRORS_PATH = PROJECT_ROOT / "data" / "synth" / "errors.parquet"
FEATURES_PATH = PROJECT_ROOT / "ml" / "features.parquet"
BASELINE_PATH = PROJECT_ROOT / "ml" / "baseline.parquet"


def test_01_who_zscore_reference_and_recomputation() -> None:
    # 3 known WHO reference cases (<= 0.02 SD)
    assert abs(z_wfa(2.459, "M", 0) - (-2.0)) <= 0.02
    assert abs(z_wfh(1.902, 45.0, "F", 100, "LENGTH") - (-3.0)) <= 0.02
    wfh_b = pd.read_csv(WHO_DIR / "wfh_boys.csv")
    row95 = wfh_b[wfh_b["index_val"] == 95.0].iloc[0]
    assert abs(z_wfh(float(row95["SD2neg"]), 95.0, "M", 1000, "HEIGHT") - (-2.0)) <= 0.02
    # Restricted tail adjustment |Z| > 3
    assert abs(z_wfa(1.701, "M", 0) - (-4.0)) <= 0.02

    # Recompute z-scores on sampled clean generated rows across village/train/test
    errors = pd.read_parquet(ERRORS_PATH)
    err_meas_ids = set(errors["meas_id"])
    for cohort_dir in (VILLAGE_DIR, TRAIN_DIR, TEST_DIR):
        meas = pd.read_parquet(cohort_dir / "measurements.parquet")
        children = pd.read_parquet(cohort_dir / "children.parquet")[["child_id", "sex"]]
        clean = meas[~meas["meas_id"].isin(err_meas_ids)].merge(children, on="child_id", how="left")
        sample = clean.sample(n=min(50, len(clean)), random_state=42)
        for _, r in sample.iterrows():
            zw = z_wfh(float(r["weight_kg"]), float(r["len_ht_cm"]), str(r["sex"]), int(r["age_days"]), str(r["meas_type"]))
            zwa = z_wfa(float(r["weight_kg"]), str(r["sex"]), int(r["age_days"]))
            zha = z_hfa(float(r["len_ht_cm"]), str(r["sex"]), int(r["age_days"]), str(r["meas_type"]))
            assert abs(zw - float(r["z_wfh"])) <= 0.02
            assert abs(zwa - float(r["z_wfa"])) <= 0.02
            assert abs(zha - float(r["z_hfa"])) <= 0.02


def test_02_zero_impossible_values_outside_errors() -> None:
    errors = pd.read_parquet(ERRORS_PATH)
    err_meas_ids = set(errors["meas_id"])

    for cohort_dir in (VILLAGE_DIR, TRAIN_DIR, TEST_DIR):
        meas = pd.read_parquet(cohort_dir / "measurements.parquet")
        clean = meas[~meas["meas_id"].isin(err_meas_ids)].sort_values(["child_id", "month_idx"])
        assert (clean["weight_kg"] > 0).all()
        assert (clean["weight_kg"] < 40.0).all()
        assert (clean["len_ht_cm"] >= 40.0).all()
        assert (clean["len_ht_cm"] <= 130.0).all()
        # No shrinking height across months outside error log
        diffs = clean.groupby("child_id")["len_ht_cm"].diff().dropna()
        assert (diffs >= -0.1).all()


def test_03_village_and_ward3_exact_counts() -> None:
    wards = pd.read_parquet(VILLAGE_DIR / "ward.parquet")
    children = pd.read_parquet(VILLAGE_DIR / "children.parquet")
    meas = pd.read_parquet(VILLAGE_DIR / "measurements.parquet")
    att = pd.read_parquet(VILLAGE_DIR / "attendance.parquet")
    users = pd.read_parquet(VILLAGE_DIR / "users.parquet")
    refs = pd.read_parquet(VILLAGE_DIR / "referrals.parquet")
    truth = pd.read_parquet(TRUTH_PATH)
    errors = pd.read_parquet(ERRORS_PATH)

    assert len(wards) == 5
    assert int(wards.loc[wards["is_hero"], "ward_no"].iloc[0]) == 3

    non_scripted = children[~children["is_scripted"]]
    assert len(non_scripted) == 200
    ward_sizes = non_scripted.groupby("ward_id").size()
    assert (ward_sizes >= 35).all() and (ward_sizes <= 45).all()

    # Ward 3 exact age split: 29 aged 3-6y (28 present on asof), 16 aged 0-3y
    w3_cids = set(non_scripted.loc[non_scripted["ward_id"] == "ward_3", "child_id"])
    assert len(w3_cids) == 45
    latest_m = meas[(meas["child_id"].isin(w3_cids)) & (meas["month_idx"] == 11)]
    assert len(latest_m) == 45
    assert int((latest_m["age_months"] >= 36.0).sum()) == 29
    assert int((latest_m["age_months"] < 36.0).sum()) == 16
    assert int((latest_m["age_months"] < 6.0).sum()) == 2
    assert int(((latest_m["age_months"] >= 6.0) & (latest_m["age_months"] < 12.0)).sum()) == 4
    assert int(((latest_m["age_months"] >= 12.0) & (latest_m["age_months"] < 24.0)).sum()) == 6
    assert int(((latest_m["age_months"] >= 24.0) & (latest_m["age_months"] < 36.0)).sum()) == 4

    # 28/29 present on asof_date in Ward 3 (3-6y)
    asof_date_str = latest_m["measured_at"].iloc[0][:10]
    w3_3to6_cids = set(latest_m.loc[latest_m["age_months"] >= 36.0, "child_id"])
    att_asof = att[(att["child_id"].isin(w3_3to6_cids)) & (att["date"] == asof_date_str)]
    assert len(att_asof) == 29
    assert int(att_asof["present"].sum()) == 28

    # Ward 3 exact condition counts on asof
    w3_truth = truth[(truth["cohort"] == "village") & (truth["child_id"].isin(w3_cids)) & (truth["month"] == 11)]
    counts = w3_truth["archetype"].value_counts().to_dict()
    assert counts.get("stable") == 22
    assert counts.get("early_drift") == 10
    assert counts.get("mam") == 3
    assert counts.get("sam") == 2
    assert counts.get("drift_then_recovery") == 4
    assert counts.get("sudden_acute") == 2
    assert counts.get("chronic_stunting") == 1
    assert counts.get("error_case") == 1

    # Clinical verification of early_drift (L2 flagged, WHO z_wfh >= -2.0)
    ed_cids = set(w3_truth.loc[w3_truth["archetype"] == "early_drift", "child_id"])
    ed_m = latest_m[latest_m["child_id"].isin(ed_cids)]
    assert (ed_m["tier"] == "YELLOW").all()
    assert (ed_m["z_wfh"] >= -2.0).all()

    # 2 open NRC referrals, 4/5 AWWs trained
    assert int((refs["status"] == "OPEN").sum()) == 2
    awws = users[users["role"] == "AWW"]
    assert len(awws) == 5
    assert int((awws["training_status"] == "COMPLETED").sum()) == 4
    assert awws.loc[awws["ward_id"] == "ward_5", "training_status"].iloc[0] == "IN_PROGRESS"
    assert (errors["ward_id"] == "ward_3").sum() >= 1


def test_04_nfhs5_prevalence_calibration() -> None:
    for name, cohort_dir in (("train", TRAIN_DIR), ("test", TEST_DIR)):
        meas = pd.read_parquet(cohort_dir / "measurements.parquet")
        meas = meas[(~meas["is_scripted"]) & (~meas["is_practice"])]
        wasting = float((meas["z_wfh"] < -2.0).mean()) * 100.0
        sev_wasting = float((meas["z_wfh"] < -3.0).mean()) * 100.0
        underweight = float((meas["z_wfa"] < -2.0).mean()) * 100.0
        assert 16.3 <= wasting <= 18.3, f"{name} wasting={wasting:.2f}%"
        assert 6.3 <= sev_wasting <= 8.3, f"{name} sev_wasting={sev_wasting:.2f}%"
        assert 31.1 <= underweight <= 33.1, f"{name} underweight={underweight:.2f}%"


def test_05_thr_miss_reason_and_stockout_rule() -> None:
    valid_reasons = {"STOCKOUT", "FAMILY_ABSENT", "MIGRATED", "UNKNOWN"}
    for cohort_dir in (VILLAGE_DIR, TRAIN_DIR, TEST_DIR):
        thr = pd.read_parquet(cohort_dir / "thr.parquet")
        misses = thr[~thr["distributed"]]
        assert misses["miss_reason"].isin(valid_reasons).all()

    # Verify STOCKOUT never increments thr_missed_streak_family in features.parquet
    features = pd.read_parquet(FEATURES_PATH)
    train_thr = pd.read_parquet(TRAIN_DIR / "thr.parquet")
    stockout_only = train_thr.groupby("child_id").filter(
        lambda g: ((~g["distributed"]) & (g["miss_reason"] == "STOCKOUT")).any()
        and not ((~g["distributed"]) & (g["miss_reason"] != "STOCKOUT")).any()
    )
    if not stockout_only.empty:
        sub_feat = features[features["child_id"].isin(set(stockout_only["child_id"]))]
        assert (sub_feat["thr_missed_streak_family"] == 0).all()


def test_06_closed_centre_days_never_absent() -> None:
    for cohort_dir in (VILLAGE_DIR, TRAIN_DIR, TEST_DIR):
        cd = pd.read_parquet(cohort_dir / "centre_day.parquet")
        att = pd.read_parquet(cohort_dir / "attendance.parquet")
        closed_ids = set(cd.loc[~cd["open"], "centre_day_id"])
        assert not att["centre_day_id"].isin(closed_ids).any()


def test_07_micro_cluster_triggers_only_in_ward3() -> None:
    children = pd.read_parquet(VILLAGE_DIR / "children.parquet")
    meas = pd.read_parquet(VILLAGE_DIR / "measurements.parquet")
    non_scripted_cids = set(children.loc[~children["is_scripted"], "child_id"])
    latest = meas[(meas["child_id"].isin(non_scripted_cids)) & (meas["month_idx"] == 11)]

    # Cluster rule: L2 early_drift (tier == YELLOW & l1_class == NORMAL) > 15% AND >= 5 kids
    for w_no in range(1, 6):
        wid = f"ward_{w_no}"
        sub = latest[latest["ward_id"] == wid]
        ed_cnt = int(((sub["tier"] == "YELLOW") & (sub["l1_class"] == "NORMAL")).sum())
        ed_pct = ed_cnt / len(sub)
        triggers = (ed_pct > 0.15) and (ed_cnt >= 5)
        if w_no == 3:
            assert triggers, f"Ward 3 should trigger cluster rule (cnt={ed_cnt}, pct={ed_pct:.3f})"
        else:
            assert not triggers, f"Ward {w_no} should NOT trigger cluster rule (cnt={ed_cnt}, pct={ed_pct:.3f})"


def test_08_scripted_and_practice_excluded_from_ml() -> None:
    features = pd.read_parquet(FEATURES_PATH)
    baseline = pd.read_parquet(BASELINE_PATH)
    assert not features["child_id"].str.contains("scripted|practice", case=False).any()
    assert not baseline["child_id"].str.contains("scripted|practice", case=False).any()
    assert not features["ward_id"].isin([f"ward_{i}" for i in range(1, 6)]).any()


def test_09_zero_leakage_and_strict_splits() -> None:
    features = pd.read_parquet(FEATURES_PATH)
    forbidden_cols = {"archetype", "true_wfh_z", "true_weight", "y_t1", "y_t2"}
    assert forbidden_cols.isdisjoint(set(features.columns))

    train_cids = set(features.loc[features["split"] == "train", "child_id"])
    val_cids = set(features.loc[features["split"] == "val", "child_id"])
    test_cids = set(features.loc[features["split"] == "test", "child_id"])
    assert train_cids.isdisjoint(val_cids)
    assert train_cids.isdisjoint(test_cids)
    assert val_cids.isdisjoint(test_cids)

    train_wids = set(features.loc[features["split"] == "train", "ward_id"])
    val_wids = set(features.loc[features["split"] == "val", "ward_id"])
    test_wids = set(features.loc[features["split"] == "test", "ward_id"])
    assert train_wids.isdisjoint(val_wids)
    assert train_wids.isdisjoint(test_wids)
    assert val_wids.isdisjoint(test_wids)


def test_10_errors_parquet_integrity() -> None:
    errors = pd.read_parquet(ERRORS_PATH)
    meas = pd.read_parquet(VILLAGE_DIR / "measurements.parquet")
    assert len(errors) > 0
    assert errors["error_type"].notna().all()
    assert errors["meas_id"].isin(set(meas["meas_id"])).all()


def test_11_baseline_matches_test_split_1to1() -> None:
    features = pd.read_parquet(FEATURES_PATH)
    baseline = pd.read_parquet(BASELINE_PATH)
    test_keys = features.loc[features["split"] == "test", ["child_id", "month"]].sort_values(["child_id", "month"]).reset_index(drop=True)
    base_keys = baseline[["child_id", "month"]].sort_values(["child_id", "month"]).reset_index(drop=True)
    pd.testing.assert_frame_equal(test_keys, base_keys)


def test_12_parquet_referential_integrity() -> None:
    village = pd.read_parquet(VILLAGE_DIR / "village.parquet")
    ward = pd.read_parquet(VILLAGE_DIR / "ward.parquet")
    users = pd.read_parquet(VILLAGE_DIR / "users.parquet")
    hh = pd.read_parquet(VILLAGE_DIR / "households.parquet")
    children = pd.read_parquet(VILLAGE_DIR / "children.parquet")
    meas = pd.read_parquet(VILLAGE_DIR / "measurements.parquet")
    att = pd.read_parquet(VILLAGE_DIR / "attendance.parquet")
    thr = pd.read_parquet(VILLAGE_DIR / "thr.parquet")
    ill = pd.read_parquet(VILLAGE_DIR / "illness.parquet")
    imm = pd.read_parquet(VILLAGE_DIR / "immunisation.parquet")
    visits = pd.read_parquet(VILLAGE_DIR / "visits.parquet")
    refs = pd.read_parquet(VILLAGE_DIR / "referrals.parquet")

    vids = set(village["village_id"])
    wids = set(ward["ward_id"])
    hhids = set(hh["household_id"])
    cids = set(children["child_id"])

    assert ward["village_id"].isin(vids).all()
    assert users["ward_id"].dropna().isin(wids).all()
    assert hh["ward_id"].isin(wids).all()
    assert children["household_id"].isin(hhids).all()
    assert children["ward_id"].isin(wids).all()
    for df in (meas, att, thr, ill, imm, visits, refs):
        assert df["child_id"].isin(cids).all()
        assert df["ward_id"].isin(wids).all()
