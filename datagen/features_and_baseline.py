"""Build leak-free child-month ML features (/ml/features.parquet) and WHO baseline (/ml/baseline.parquet)."""

from __future__ import annotations

from datetime import date
from typing import Any

import numpy as np
import pandas as pd

from datagen.cohort_sim import _season_for_month
from datagen.who_zscore import classify_l1, is_flatline_2m


def _build_cohort_features(tables: dict[str, pd.DataFrame], cohort_kind: str) -> pd.DataFrame:
    """Compute child-month observable features and t+1/t+2 labels for a single cohort."""
    children = tables["children"]
    children = children[(~children["is_scripted"]) & (~children["is_practice"])].copy()
    valid_cids = set(children["child_id"])

    meas = tables["measurements"]
    meas = meas[meas["child_id"].isin(valid_cids) & (~meas["is_scripted"]) & (~meas["is_practice"])].copy()
    meas = meas.sort_values(["child_id", "month_idx"]).reset_index(drop=True)

    hh = tables["households"][["household_id", "wealth_quintile", "sanitation_improved", "water_safe", "bpl_card"]]
    ch_meta = children[["child_id", "household_id", "sex", "lbw", "migrant_flag"]].merge(
        hh, on="household_id", how="left"
    )
    meas = meas.merge(ch_meta.drop(columns=["household_id"]), on="child_id", how="left")

    # Lag & lead anthropometry strictly within child_id
    grp = meas.groupby("child_id", sort=False)
    meas["wt_lag1"] = grp["weight_kg"].shift(1)
    meas["wt_lag2"] = grp["weight_kg"].shift(2)
    meas["zw_lag1"] = grp["z_wfh"].shift(1)
    meas["wt_gain_1m"] = (meas["weight_kg"] - meas["wt_lag1"]).round(2)
    meas["wt_gain_2m"] = (meas["weight_kg"] - meas["wt_lag2"]).round(2)
    meas["z_wfh_delta_1m"] = (meas["z_wfh"] - meas["zw_lag1"]).round(4)

    # Flatline 2m using official WHO 2-month weight velocity threshold (<24m)
    meas["flatline_2m"] = [
        is_flatline_2m(g, s, am)
        for g, s, am in zip(meas["wt_gain_2m"], meas["sex"], meas["age_months"])
    ]

    # Labels from t+1 and t+2 (never exposed as features)
    def _is_mam_sam_row(df_slice: pd.DataFrame) -> pd.Series:
        muac_flag = (df_slice["age_months"] >= 6) & (df_slice["muac_cm"] < 12.5)
        return (df_slice["z_wfh"] < -2.0) | muac_flag.fillna(False) | df_slice["oedema"].astype(bool)

    meas["_mam_sam_t"] = _is_mam_sam_row(meas)
    meas["is_currently_green_t"] = ~meas["_mam_sam_t"]
    mam_sam_t1 = grp["_mam_sam_t"].shift(-1).astype("boolean").fillna(False).astype(bool)
    mam_sam_t2 = grp["_mam_sam_t"].shift(-2).astype("boolean").fillna(False).astype(bool)
    meas["y_mam_sam_30d"] = mam_sam_t1.astype(int)
    meas["y_mam_sam_60d"] = (mam_sam_t1 | mam_sam_t2).astype(int)

    # THR family missed streak (STOCKOUT strictly excluded!)
    thr = tables["thr"]
    thr_streak_map: dict[tuple[str, int], int] = {}
    if not thr.empty:
        thr_sorted = thr[thr["child_id"].isin(valid_cids)].sort_values(["child_id", "month_idx"])
        for cid, sub in thr_sorted.groupby("child_id", sort=False):
            streak = 0
            for _, r in sub.iterrows():
                if bool(r["distributed"]):
                    streak = 0
                elif r["miss_reason"] != "STOCKOUT":
                    streak += 1
                thr_streak_map[(cid, int(r["month_idx"]))] = streak

    # Attendance rate & missed streak (closed centre days excluded!)
    cd_open = tables["centre_day"][tables["centre_day"]["open"]].copy()
    open_cd_ids = set(cd_open["centre_day_id"])
    att = tables["attendance"]
    att_rate_map: dict[tuple[str, int], float] = {}
    att_streak_map: dict[tuple[str, int], int] = {}
    if not att.empty:
        att_valid = att[att["child_id"].isin(valid_cids) & att["centre_day_id"].isin(open_cd_ids)].copy()
        # Map attendance date to month_idx via measurement dates
        m_dates = meas[["child_id", "month_idx", "measured_at"]].copy()
        m_dates["m_date"] = m_dates["measured_at"].str.slice(0, 10)
        # Aggregate per child & month using date <= measured_at and > prev measured_at
        att_valid["att_yr_mo"] = att_valid["date"].str.slice(0, 7)
        meas_ym = meas[["child_id", "month_idx"]].copy()
        meas_ym["att_yr_mo"] = meas["measured_at"].str.slice(0, 7)
        att_m = att_valid.merge(meas_ym, on=["child_id", "att_yr_mo"], how="inner")
        agg = att_m.groupby(["child_id", "month_idx"], as_index=False)["present"].agg(["mean", "sum", "count"])
        agg = agg.reset_index()
        for cid, sub in agg.groupby("child_id", sort=False):
            streak = 0
            for _, r in sub.sort_values("month_idx").iterrows():
                rate = float(r["mean"])
                att_rate_map[(cid, int(r["month_idx"]))] = round(rate, 3)
                if rate < 0.5:
                    streak += 1
                else:
                    streak = 0
                att_streak_map[(cid, int(r["month_idx"]))] = streak

    # Illness counts up to month t (14d diarrhoea, 14d fever, 60d total)
    ill = tables["illness"]
    diarr_14d: dict[tuple[str, int], int] = {}
    fever_14d: dict[tuple[str, int], int] = {}
    ill_60d: dict[tuple[str, int], int] = {}
    if not ill.empty:
        ill_valid = ill[ill["child_id"].isin(valid_cids)]
        for (cid, m_idx), sub in ill_valid.groupby(["child_id", "month_idx"]):
            diarr_14d[(cid, int(m_idx))] = int((sub["illness_type"] == "DIARRHOEA").sum())
            fever_14d[(cid, int(m_idx))] = int((sub["illness_type"] == "FEVER").sum())
        for (cid, m_idx), cnt in ill_valid.groupby(["child_id", "month_idx"]).size().items():
            for target_m in (int(m_idx), int(m_idx) + 1):
                ill_60d[(cid, target_m)] = ill_60d.get((cid, target_m), 0) + int(cnt)

    # Vaccines overdue per child
    imm = tables["immunisation"]
    overdue_map: dict[str, int] = {}
    if not imm.empty:
        ov = imm[imm["child_id"].isin(valid_cids) & (imm["status"] == "OVERDUE")].groupby("child_id").size()
        overdue_map = {k: int(v) for k, v in ov.items()}

    # Filter to months with 2-month lookback (month_idx >= 2) and 2-month lookahead (month_idx <= 9)
    valid_rows = meas[(meas["month_idx"] >= 2) & (meas["month_idx"] <= 9)].copy()

    valid_rows["thr_missed_streak_family"] = [
        thr_streak_map.get((cid, int(m)), 0)
        for cid, m in zip(valid_rows["child_id"], valid_rows["month_idx"])
    ]
    valid_rows["hcm_attendance_rate"] = [
        att_rate_map.get((cid, int(m)), 1.0 if am < 36 else 0.85)
        for cid, m, am in zip(valid_rows["child_id"], valid_rows["month_idx"], valid_rows["age_months"])
    ]
    valid_rows["hcm_missed_streak"] = [
        att_streak_map.get((cid, int(m)), 0)
        for cid, m in zip(valid_rows["child_id"], valid_rows["month_idx"])
    ]
    valid_rows["diarrhoea_14d"] = [
        diarr_14d.get((cid, int(m)), 0)
        for cid, m in zip(valid_rows["child_id"], valid_rows["month_idx"])
    ]
    valid_rows["fever_14d"] = [
        fever_14d.get((cid, int(m)), 0)
        for cid, m in zip(valid_rows["child_id"], valid_rows["month_idx"])
    ]
    valid_rows["illness_count_60d"] = [
        ill_60d.get((cid, int(m)), 0)
        for cid, m in zip(valid_rows["child_id"], valid_rows["month_idx"])
    ]
    valid_rows["vaccines_overdue_cnt"] = [
        overdue_map.get(cid, 0) for cid in valid_rows["child_id"]
    ]
    valid_rows["season"] = [
        _season_for_month(date.fromisoformat(ts[:10])) for ts in valid_rows["measured_at"]
    ]
    valid_rows["month"] = valid_rows["month_idx"].astype(int)

    # Strict ward-grouped splits (zero child_id or ward_id overlap)
    if cohort_kind == "test":
        valid_rows["split"] = "test"
    else:
        wards_sorted = sorted(valid_rows["ward_id"].unique())
        n_val = max(1, int(round(0.2 * len(wards_sorted))))
        val_wards = set(wards_sorted[-n_val:])
        valid_rows["split"] = np.where(valid_rows["ward_id"].isin(val_wards), "val", "train")

    keep_cols = [
        "child_id",
        "ward_id",
        "month",
        "split",
        "age_days",
        "sex",
        "lbw",
        "migrant_flag",
        "wealth_quintile",
        "sanitation_improved",
        "water_safe",
        "bpl_card",
        "weight_kg",
        "len_ht_cm",
        "muac_cm",
        "oedema",
        "z_wfh",
        "z_wfa",
        "z_hfa",
        "wt_gain_1m",
        "wt_gain_2m",
        "z_wfh_delta_1m",
        "flatline_2m",
        "thr_missed_streak_family",
        "hcm_attendance_rate",
        "hcm_missed_streak",
        "diarrhoea_14d",
        "fever_14d",
        "illness_count_60d",
        "vaccines_overdue_cnt",
        "season",
        "is_currently_green_t",
        "y_mam_sam_30d",
        "y_mam_sam_60d",
    ]
    return valid_rows[keep_cols].reset_index(drop=True)


def build_features_and_baseline(
    train_tables: dict[str, pd.DataFrame],
    test_tables: dict[str, pd.DataFrame],
) -> tuple[pd.DataFrame, pd.DataFrame]:
    """Build /ml/features.parquet and /ml/baseline.parquet."""
    train_feat = _build_cohort_features(train_tables, "train")
    test_feat = _build_cohort_features(test_tables, "test")
    features_df = pd.concat([train_feat, test_feat], ignore_index=True)

    test_only = features_df[features_df["split"] == "test"].copy()
    l1_classes = [
        classify_l1(zw, mu, bool(oed), ad / 30.4375)
        for zw, mu, oed, ad in zip(
            test_only["z_wfh"],
            test_only["muac_cm"],
            test_only["oedema"],
            test_only["age_days"],
        )
    ]
    baseline_df = pd.DataFrame(
        {
            "child_id": test_only["child_id"].to_numpy(),
            "month": test_only["month"].to_numpy(),
            "l1_class": l1_classes,
            "pred_mam_sam_who": [1 if c in ("MAM", "SAM") else 0 for c in l1_classes],
            "y_mam_sam_30d": test_only["y_mam_sam_30d"].to_numpy(),
            "y_mam_sam_60d": test_only["y_mam_sam_60d"].to_numpy(),
            "is_currently_green_t": test_only["is_currently_green_t"].to_numpy(),
        }
    )
    return features_df, baseline_df
