"""Generate deterministic golden contract vectors in contract-tests/golden/*.json.

Reuses authoritative Python implementations from datagen/, ml/, and backend/
so P1 and P3 verify strict mathematical parity across Python and JavaScript.
"""

from __future__ import annotations

import json
import os
import sys
from datetime import date, timedelta
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parent.parent
BACKEND_DIR = PROJECT_ROOT / "backend"
for p in (PROJECT_ROOT, BACKEND_DIR):
    if str(p) not in sys.path:
        sys.path.insert(0, str(p))

from app.models.core import Attendance, Child, Illness, Measurement, Thr  # noqa: E402
from app.services.forecast import compute_z_forecast  # noqa: E402
from app.services.risk_engine import (  # noqa: E402
    apply_muac_band_fallback,
    compute_child_risk_objects,
    merge_layered_tier,
)
from app.services.vaccines import load_uip_schedule, vaccine_status  # noqa: E402
from app.services.whatif import compute_whatif_simulation  # noqa: E402
from datagen.who_zscore import MONTH_DAYS, classify_l1, normalize_len_ht, z_wfh  # noqa: E402
from ml.kalman_growth import kalman_trajectory  # noqa: E402

GOLDEN_DIR = PROJECT_ROOT / "contract-tests" / "golden"


def _write_json(filename: str, payload: list[dict]) -> None:
    GOLDEN_DIR.mkdir(parents=True, exist_ok=True)
    out_path = GOLDEN_DIR / filename
    out_path.write_text(json.dumps(payload, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


def generate_kalman_vectors() -> list[dict]:
    cases = [
        ("declining_to_mam", [0, 30, 60, 90], [-0.9, -1.2, -1.5, -1.8]),
        ("noisy_flatline", [0, 30, 60, 90], [-1.4, -1.45, -1.42, -1.44]),
        ("recovering_child", [0, 30, 60], [-1.8, -1.5, -1.2]),
        ("single_point", [0], [-1.2]),
    ]
    return [
        {
            "id": cid,
            "input": {"dates_days": days, "z_obs": z_vals},
            "expected": kalman_trajectory(days, z_vals),
        }
        for cid, days, z_vals in cases
    ]


def generate_l1_vectors() -> list[dict]:
    cases = [
        ("boy_14m_normal_length", {"sex": "M", "age_days": 426, "weight_kg": 9.8, "len_ht_cm": 77.0, "meas_type": "LENGTH", "muac_cm": 13.6, "muac_band": None, "oedema": False, "muac_band_enabled": False}),
        ("girl_24m_exact_boundary_height", {"sex": "F", "age_days": 731, "weight_kg": 9.1, "len_ht_cm": 85.0, "meas_type": "HEIGHT", "muac_cm": 12.8, "muac_band": None, "oedema": False, "muac_band_enabled": False}),
        ("length_height_0_7_swap_under_24m", {"sex": "M", "age_days": 540, "weight_kg": 8.4, "len_ht_cm": 80.0, "meas_type": "HEIGHT", "muac_cm": 12.9, "muac_band": None, "oedema": False, "muac_band_enabled": False}),
        ("height_length_0_7_swap_over_24m", {"sex": "F", "age_days": 900, "weight_kg": 10.6, "len_ht_cm": 89.0, "meas_type": "LENGTH", "muac_cm": 13.1, "muac_band": None, "oedema": False, "muac_band_enabled": False}),
        ("sam_muac_under_11_5", {"sex": "F", "age_days": 300, "weight_kg": 8.4, "len_ht_cm": 71.0, "meas_type": "LENGTH", "muac_cm": 11.2, "muac_band": None, "oedema": False, "muac_band_enabled": False}),
        ("mam_muac_12_1", {"sex": "M", "age_days": 450, "weight_kg": 9.6, "len_ht_cm": 78.0, "meas_type": "LENGTH", "muac_cm": 12.1, "muac_band": None, "oedema": False, "muac_band_enabled": False}),
        ("infant_under_6m_ignores_muac", {"sex": "M", "age_days": 120, "weight_kg": 6.4, "len_ht_cm": 62.0, "meas_type": "LENGTH", "muac_cm": 10.9, "muac_band": None, "oedema": False, "muac_band_enabled": False}),
        ("oedema_unconditional_sam", {"sex": "M", "age_days": 650, "weight_kg": 10.5, "len_ht_cm": 82.0, "meas_type": "HEIGHT", "muac_cm": 13.8, "muac_band": None, "oedema": True, "muac_band_enabled": False}),
        ("f17_muac_band_red_enabled", {"sex": "F", "age_days": 420, "weight_kg": 9.0, "len_ht_cm": 75.0, "meas_type": "LENGTH", "muac_cm": None, "muac_band": "RED", "oedema": False, "muac_band_enabled": True}),
        ("f17_muac_band_yellow_enabled", {"sex": "M", "age_days": 420, "weight_kg": 9.4, "len_ht_cm": 75.0, "meas_type": "LENGTH", "muac_cm": None, "muac_band": "YELLOW", "oedema": False, "muac_band_enabled": True}),
    ]
    out: list[dict] = []
    for cid, inp in cases:
        adj_cm, canon_type = normalize_len_ht(inp["len_ht_cm"], inp["age_days"], inp["meas_type"])
        zw = round(z_wfh(inp["weight_kg"], inp["len_ht_cm"], inp["sex"], inp["age_days"], inp["meas_type"]), 4)
        age_m = inp["age_days"] / MONTH_DAYS
        l1 = classify_l1(zw, inp["muac_cm"], inp["oedema"], age_m)
        l1 = apply_muac_band_fallback(
            l1,
            inp["muac_cm"],
            inp["muac_band"],
            age_m,
            muac_band_enabled=inp["muac_band_enabled"],
        )
        out.append(
            {
                "id": cid,
                "input": inp,
                "expected": {
                    "adjusted_cm": round(adj_cm, 2),
                    "canonical_type": canon_type,
                    "z_wfh": zw,
                    "l1_class": l1,
                },
            }
        )
    return out


def generate_merge_tier_vectors() -> list[dict]:
    cases = [
        ("normal_low_ml_green", {"l1_class": "NORMAL", "l2_flags": [], "p30": 0.05, "p60": 0.08}),
        ("normal_flatline_yellow", {"l1_class": "NORMAL", "l2_flags": ["FLATLINE"], "p30": 0.05, "p60": 0.08}),
        ("normal_p30_yellow_raise", {"l1_class": "NORMAL", "l2_flags": [], "p30": 0.25, "p60": 0.12}),
        ("normal_p30_red_raise", {"l1_class": "NORMAL", "l2_flags": [], "p30": 0.58, "p60": 0.30}),
        ("mam_floor_cannot_downgrade", {"l1_class": "MAM", "l2_flags": [], "p30": 0.01, "p60": 0.01}),
        ("sam_floor_cannot_downgrade", {"l1_class": "SAM", "l2_flags": [], "p30": 0.01, "p60": 0.01}),
        ("danger_sign_green_to_yellow", {"l1_class": "NORMAL", "l2_flags": ["DANGER_SIGN"], "p30": 0.05, "p60": 0.08}),
        ("danger_sign_mam_to_red_cap", {"l1_class": "MAM", "l2_flags": ["DANGER_SIGN"], "p30": 0.05, "p60": 0.08}),
        ("danger_sign_sam_stays_red", {"l1_class": "SAM", "l2_flags": ["DANGER_SIGN"], "p30": 0.90, "p60": 0.95}),
    ]
    return [
        {
            "id": cid,
            "input": inp,
            "expected": {
                "tier": merge_layered_tier(inp["l1_class"], inp["l2_flags"], inp["p30"], inp["p60"])
            },
        }
        for cid, inp in cases
    ]


def generate_l2_flags_vectors() -> list[dict]:
    asof = date(2026, 10, 15)
    dob_36 = date(2023, 6, 1)

    # Pure L2 rule fixture matrix verified across Python and JS engines
    base_child = Child(child_id="chd_g1", household_id="hh_1", ward_id="ward_3", dob=dob_36, sex="M", lbw=False)
    healthy_m = [Measurement(meas_id="m1", child_id="chd_g1", ward_id="ward_3", date=asof, age_days=(asof - dob_36).days, weight_kg=14.0, len_ht_cm=96.0, meas_type="HEIGHT", muac_cm=13.5, oedema=False, z_wfh=0.0, l1_class="NORMAL")]

    # Case 1: THR stockout excluded from SILENT_DROPOFF
    thr_stockout = [
        Thr(child_id="chd_g1", period="2026-09", ward_id="ward_3", entitled=True, collected=False, miss_reason="STOCKOUT"),
        Thr(child_id="chd_g1", period="2026-10", ward_id="ward_3", entitled=True, collected=False, miss_reason="STOCKOUT"),
    ]
    rk_stock, _, _, _, _, _ = compute_child_risk_objects(
        base_child, healthy_m, thr_stockout, set(), [], 0, [], asof, vaccines_enabled=False, lethargy_enabled=True
    )

    # Case 2: 2x lethargic in 7 days -> DANGER_SIGN fires & tier = YELLOW
    att_2x = [
        Attendance(child_id="chd_g1", date=date(2026, 10, 12), present=True, hcm_taken=True, lethargic=True),
        Attendance(child_id="chd_g1", date=date(2026, 10, 15), present=True, hcm_taken=True, lethargic=True),
    ]
    rk_ds2, _, _, _, _, _ = compute_child_risk_objects(
        base_child, healthy_m, [], set(), att_2x, 0, [], asof, vaccines_enabled=False, lethargy_enabled=True
    )

    # Case 3: 1x lethargic + illness -> DANGER_SIGN fires & tier = YELLOW
    ill_feb = [Illness(ill_id="i1", child_id="chd_g1", ward_id="ward_3", start=date(2026, 10, 14), type="FEVER")]
    rk_ds_ill, _, _, _, _, _ = compute_child_risk_objects(
        base_child, healthy_m, [], set(), att_2x[1:], 0, ill_feb, asof, vaccines_enabled=False, lethargy_enabled=True
    )

    # Case 4: 1x lethargic healthy -> no DANGER_SIGN, stays GREEN
    rk_ds1, _, _, _, _, _ = compute_child_risk_objects(
        base_child, healthy_m, [], set(), att_2x[1:], 0, [], asof, vaccines_enabled=False, lethargy_enabled=True
    )

    # Case 5: Closed centre_day excluded from HCM_DROPOFF
    closed = {date(2026, 10, 12), date(2026, 10, 13)}
    att_closed = [
        Attendance(child_id="chd_g1", date=date(2026, 10, 11), present=True, hcm_taken=True, lethargic=False),
        Attendance(child_id="chd_g1", date=date(2026, 10, 12), present=False, hcm_taken=False, lethargic=False),
        Attendance(child_id="chd_g1", date=date(2026, 10, 13), present=False, hcm_taken=False, lethargic=False),
        Attendance(child_id="chd_g1", date=date(2026, 10, 14), present=False, hcm_taken=False, lethargic=False),
        Attendance(child_id="chd_g1", date=date(2026, 10, 15), present=False, hcm_taken=False, lethargic=False),
    ]
    rk_closed, _, _, _, _, _ = compute_child_risk_objects(
        base_child, healthy_m, [], closed, att_closed, 0, [], asof, vaccines_enabled=False, lethargy_enabled=True
    )

    return [
        {
            "id": "stockout_excluded_from_silent_dropoff",
            "input": {
                "child": {"child_id": "chd_g1", "dob": "2023-06-01", "sex": "M", "lbw": False},
                "measurements": [{"date": "2026-10-15", "weight_kg": 14.0, "len_ht_cm": 96.0, "muac_cm": 13.5, "oedema": False, "z_wfh": 0.0}],
                "thr": [
                    {"period": "2026-09", "collected": False, "miss_reason": "STOCKOUT"},
                    {"period": "2026-10", "collected": False, "miss_reason": "STOCKOUT"},
                ],
                "illness": [{"start": "2026-10-14", "type": "DIARRHOEA"}],
                "asof": "2026-10-15",
            },
            "expected": {"has_silent_dropoff": "SILENT_DROPOFF" in rk_stock.l2_flags, "tier": rk_stock.tier},
        },
        {
            "id": "lethargic_2x_in_7d_fires_danger_sign",
            "input": {
                "child": {"child_id": "chd_g1", "dob": "2023-06-01", "sex": "M", "lbw": False},
                "measurements": [{"date": "2026-10-15", "weight_kg": 14.0, "len_ht_cm": 96.0, "muac_cm": 13.5, "oedema": False, "z_wfh": 0.0}],
                "attendance": [
                    {"date": "2026-10-12", "present": True, "lethargic": True},
                    {"date": "2026-10-15", "present": True, "lethargic": True},
                ],
                "asof": "2026-10-15",
            },
            "expected": {"l2_flags": list(rk_ds2.l2_flags), "tier": rk_ds2.tier},
        },
        {
            "id": "lethargic_1x_with_illness_fires_danger_sign",
            "input": {
                "child": {"child_id": "chd_g1", "dob": "2023-06-01", "sex": "M", "lbw": False},
                "measurements": [{"date": "2026-10-15", "weight_kg": 14.0, "len_ht_cm": 96.0, "muac_cm": 13.5, "oedema": False, "z_wfh": 0.0}],
                "attendance": [{"date": "2026-10-15", "present": True, "lethargic": True}],
                "illness": [{"start": "2026-10-14", "type": "FEVER"}],
                "asof": "2026-10-15",
            },
            "expected": {"l2_flags": list(rk_ds_ill.l2_flags), "tier": rk_ds_ill.tier},
        },
        {
            "id": "lethargic_1x_healthy_stays_green",
            "input": {
                "child": {"child_id": "chd_g1", "dob": "2023-06-01", "sex": "M", "lbw": False},
                "measurements": [{"date": "2026-10-15", "weight_kg": 14.0, "len_ht_cm": 96.0, "muac_cm": 13.5, "oedema": False, "z_wfh": 0.0}],
                "attendance": [{"date": "2026-10-15", "present": True, "lethargic": True}],
                "asof": "2026-10-15",
            },
            "expected": {"l2_flags": list(rk_ds1.l2_flags), "tier": rk_ds1.tier},
        },
        {
            "id": "closed_centre_days_prevent_false_hcm_dropoff",
            "input": {
                "child": {"child_id": "chd_g1", "dob": "2023-06-01", "sex": "M", "lbw": False},
                "measurements": [{"date": "2026-10-15", "weight_kg": 14.0, "len_ht_cm": 96.0, "muac_cm": 13.5, "oedema": False, "z_wfh": 0.0}],
                "centreDays": [
                    {"date": "2026-10-12", "open": False},
                    {"date": "2026-10-13", "open": False},
                ],
                "attendance": [
                    {"date": "2026-10-11", "present": True, "lethargic": False},
                    {"date": "2026-10-12", "present": False, "lethargic": False},
                    {"date": "2026-10-13", "present": False, "lethargic": False},
                    {"date": "2026-10-14", "present": False, "lethargic": False},
                    {"date": "2026-10-15", "present": False, "lethargic": False},
                ],
                "asof": "2026-10-15",
            },
            "expected": {"has_hcm_dropoff": "HCM_DROPOFF" in rk_closed.l2_flags, "tier": rk_closed.tier},
        },
        {
            "id": "future_ration_misses_do_not_change_historical_risk",
            "input": {
                "child": {"child_id": "chd_g1", "dob": "2023-06-01", "sex": "M"},
                "thr": [
                    {"period": month, "collected": False, "miss_reason": "FAMILY_ABSENT"}
                    for month in ("2026-10", "2026-11", "2026-12")
                ],
                "asof": "2026-10-15",
            },
            "expected": {"has_silent_dropoff": False, "tier": "GREEN"},
        },
        {
            "id": "two_family_misses_with_an_intervening_stockout",
            "input": {
                "child": {"child_id": "chd_g1", "dob": "2023-06-01", "sex": "M"},
                "thr": [
                    {"period": "2026-08", "collected": False, "miss_reason": "FAMILY_ABSENT"},
                    {"period": "2026-09", "collected": False, "miss_reason": "STOCKOUT"},
                    {"period": "2026-10", "collected": False, "miss_reason": "FAMILY_ABSENT"},
                ],
                "asof": "2026-10-15",
            },
            "expected": {"has_silent_dropoff": True, "tier": "YELLOW"},
        },
        {
            "id": "completed_pickup_resets_family_missed_pickups",
            "input": {
                "child": {"child_id": "chd_g1", "dob": "2023-06-01", "sex": "M"},
                "thr": [
                    {"period": "2026-08", "collected": False, "miss_reason": "FAMILY_ABSENT"},
                    {"period": "2026-09", "collected": True, "collected_on": "2026-09-20"},
                    {"period": "2026-10", "collected": False, "miss_reason": "FAMILY_ABSENT"},
                ],
                "asof": "2026-10-15",
            },
            "expected": {"has_silent_dropoff": False, "tier": "GREEN"},
        },
        {
            "id": "three_absences_in_latest_five_open_records",
            "input": {
                "child": {"child_id": "chd_g1", "dob": "2023-06-01", "sex": "M"},
                "attendance": [
                    {"date": f"2026-10-{day:02d}", "present": day in (10, 14)}
                    for day in (10, 11, 12, 13, 14, 15)
                ],
                "centreDays": [{"date": "2026-10-12", "open": False}],
                "asof": "2026-10-15",
            },
            "expected": {"has_hcm_dropoff": True, "tier": "YELLOW"},
        },
    ]


def generate_forecast_vectors() -> list[dict]:
    asof = date(2026, 10, 15)
    cases = [
        (
            "steady_decline_to_mam",
            [("2026-07-15", -0.8, False), ("2026-08-15", -1.1, False), ("2026-09-15", -1.4, False), ("2026-10-15", -1.7, False)],
        ),
        (
            "steady_decline_to_sam",
            [("2026-07-15", -2.1, False), ("2026-08-15", -2.3, False), ("2026-09-15", -2.5, False), ("2026-10-15", -2.7, False)],
        ),
        (
            "recovering_plateau",
            [("2026-08-15", -1.8, False), ("2026-09-15", -1.5, False), ("2026-10-15", -1.2, False)],
        ),
        (
            "noisy_flat_within_threshold",
            [("2026-08-15", -1.4, False), ("2026-09-15", -1.42, False), ("2026-10-15", -1.43, False)],
        ),
        (
            "only_two_points",
            [("2026-09-15", -1.3, False), ("2026-10-15", -1.6, False)],
        ),
        (
            "already_below_sam_threshold",
            [("2026-08-15", -2.8, False), ("2026-09-15", -3.0, False), ("2026-10-15", -3.2, False)],
        ),
        (
            "latest_dq_flagged_hidden",
            [("2026-07-15", -0.8, False), ("2026-08-15", -1.1, False), ("2026-09-15", -1.4, False), ("2026-10-15", -1.7, True)],
        ),
    ]
    out: list[dict] = []
    for cid, raw_pts in cases:
        latest_flagged = bool(raw_pts[-1][2]) if raw_pts else False
        clean_pts = [(date.fromisoformat(dt), z) for dt, z, flg in raw_pts if not flg]
        fc = None if latest_flagged else compute_z_forecast(clean_pts, asof)
        out.append(
            {
                "id": cid,
                "input": {
                    "measurements": [{"date": dt, "z_wfh": z, "dq_flagged": flg} for dt, z, flg in raw_pts],
                    "asof": asof.isoformat(),
                },
                "expected": {
                    "forecast": {
                        "target": fc.target,
                        "weeksLow": fc.weeks_low,
                        "weeksHigh": fc.weeks_high,
                        "nPoints": fc.n_points,
                    }
                    if fc is not None
                    else None
                },
            }
        )
    return out


def generate_vaccine_vectors() -> list[dict]:
    schedule = load_uip_schedule()
    penta1 = next(d for d in schedule if d["dose_code"] == "PENTA-1")
    dob = "2026-01-01"
    dob_d = date.fromisoformat(dob)
    start_days = int(penta1.get("window_start_days", penta1["due_days"]))
    end_days = int(penta1.get("window_end_days", start_days))
    grace = 14

    cases = [
        ("upcoming_before_window", {"dob": dob, "dose": penta1, "givenOn": None, "source": None, "asof": (dob_d + timedelta(days=start_days - 5)).isoformat(), "graceDays": grace}),
        ("due_on_start_day", {"dob": dob, "dose": penta1, "givenOn": None, "source": None, "asof": (dob_d + timedelta(days=start_days)).isoformat(), "graceDays": grace}),
        ("due_on_final_grace_day", {"dob": dob, "dose": penta1, "givenOn": None, "source": None, "asof": (dob_d + timedelta(days=end_days + grace)).isoformat(), "graceDays": grace}),
        ("overdue_after_grace", {"dob": dob, "dose": penta1, "givenOn": None, "source": None, "asof": (dob_d + timedelta(days=end_days + grace + 1)).isoformat(), "graceDays": grace}),
        ("unknown_lost_card", {"dob": dob, "dose": penta1, "givenOn": None, "source": "UNKNOWN", "asof": (dob_d + timedelta(days=end_days + grace + 10)).isoformat(), "graceDays": grace}),
        ("given_recorded_date", {"dob": dob, "dose": penta1, "givenOn": "2026-02-15", "source": "CARD", "asof": (dob_d + timedelta(days=end_days + grace + 10)).isoformat(), "graceDays": grace}),
    ]
    out: list[dict] = []
    for cid, inp in cases:
        st = vaccine_status(
            dob=date.fromisoformat(inp["dob"]),
            dose=inp["dose"],
            given_on=date.fromisoformat(inp["givenOn"]) if inp["givenOn"] else None,
            source=inp["source"],
            asof=date.fromisoformat(inp["asof"]),
            grace_days=inp["graceDays"],
        )
        out.append({"id": cid, "input": inp, "expected": {"status": st}})
    return out


def generate_whatif_vectors() -> list[dict]:
    base_risky = {
        "age_days": 420,
        "sex": 1,
        "lbw": 0,
        "migrant_flag": 0,
        "wealth_quintile": 2,
        "sanitation_improved": 1,
        "water_safe": 1,
        "bpl_card": 1,
        "weight_kg": 8.4,
        "len_ht_cm": 75.5,
        "muac_cm": 12.9,
        "oedema": 0,
        "z_wfh": -1.6,
        "z_wfa": -1.7,
        "z_hfa": -1.1,
        "wt_gain_1m": 0.0,
        "wt_gain_2m": 0.1,
        "z_wfh_delta_1m": -0.2,
        "flatline_2m": 1,
        "thr_missed_streak_family": 2,
        "hcm_attendance_rate": 0.4,
        "hcm_missed_streak": 4,
        "diarrhoea_14d": 1,
        "fever_14d": 0,
        "illness_count_60d": 2,
        "vaccines_overdue_cnt": 2,
        "season": 2.0,
    }
    cases = [
        ("thr_only", base_risky, {"thrCollected": True, "attendanceImproved": False, "vaccinesUpToDate": False, "illnessPrevented": False}),
        ("illness_monotone_clamp", base_risky, {"thrCollected": False, "attendanceImproved": False, "vaccinesUpToDate": False, "illnessPrevented": True}),
        ("all_modifiable_protective", base_risky, {"thrCollected": True, "attendanceImproved": True, "vaccinesUpToDate": True, "illnessPrevented": True}),
    ]
    return [
        {
            "id": cid,
            "input": {"features": feats, "changes": changes},
            "expected": compute_whatif_simulation(feats, changes),
        }
        for cid, feats, changes in cases
    ]


def main() -> int:
    os.environ["FEATURE_VACCINES"] = "true"
    os.environ["FEATURE_LETHARGY"] = "true"
    suites = {
        "kalman.json": generate_kalman_vectors(),
        "l1_classify.json": generate_l1_vectors(),
        "l2_flags.json": generate_l2_flags_vectors(),
        "merge_tier.json": generate_merge_tier_vectors(),
        "forecast.json": generate_forecast_vectors(),
        "vaccine_status.json": generate_vaccine_vectors(),
        "whatif.json": generate_whatif_vectors(),
    }
    for fname, vecs in suites.items():
        _write_json(fname, vecs)
        print(f"Wrote {len(vecs)} golden vectors -> contract-tests/golden/{fname}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
