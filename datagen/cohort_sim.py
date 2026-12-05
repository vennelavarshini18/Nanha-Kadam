"""Story-first causal simulation for longitudinal child growth cohorts (train & test)."""

from __future__ import annotations

from datetime import date, timedelta
from typing import Any

import numpy as np
import pandas as pd

from datagen.who_zscore import (
    MONTH_DAYS,
    classify_l1,
    inverse_lms,
    lms_median_height_for_age,
    lms_weight_for_len_ht,
    z_hfa,
    z_muac,
    z_wfa,
    z_wfh,
)

ARCHETYPES = (
    "stable",
    "early_drift",
    "chronic_stunting",
    "sudden_acute",
    "drift_then_recovery",
    "sam_with_complications",
    "lbw",
    "seasonal_migrant",
)

ILLNESS_TYPES = ("FEVER", "DIARRHOEA", "COUGH", "VOMITING", "LETHARGY")
THR_MISS_REASONS = ("STOCKOUT", "FAMILY_ABSENT", "MIGRATED", "UNKNOWN")

# Minimal synthetic UP UIP immunization schedule fallback (used if /content/uip_schedule.json is absent)
DEFAULT_UIP_SCHEDULE = [
    {"age_months": 0, "dose_code": "BCG", "name_hi": "बीसीजी", "due_months": 0},
    {"age_months": 0, "dose_code": "OPV_0", "name_hi": "ओपीवी-0", "due_months": 0},
    {"age_months": 1.5, "dose_code": "PENTA_1", "name_hi": "पेंटावैलेंट-1", "due_months": 2},
    {"age_months": 2.5, "dose_code": "PENTA_2", "name_hi": "पेंटावैलेंट-2", "due_months": 3},
    {"age_months": 3.5, "dose_code": "PENTA_3", "name_hi": "पेंटावैलेंट-3", "due_months": 4},
    {"age_months": 9, "dose_code": "MR_1", "name_hi": "खसरा-रूबेला-1", "due_months": 9},
    {"age_months": 16, "dose_code": "DPT_B1", "name_hi": "डीपीटी बूस्टर-1", "due_months": 16},
    {"age_months": 16, "dose_code": "MR_2", "name_hi": "खसरा-रूबेला-2", "due_months": 16},
]

SYNTHETIC_FIRST_NAMES_M = [
    ("Aarav", "आरव"), ("Vihaan", "विहान"), ("Aditya", "आदित्य"), ("Reyansh", "रेयांश"),
    ("Arjun", "अर्जुन"), ("Sai", "साई"), ("Krishna", "कृष्ण"), ("Ishaan", "ईशान"),
    ("Shaurya", "शौर्य"), ("Atharv", "अथर्व"), ("Kabir", "कबीर"), ("Rohan", "रोहन"),
    ("Vivaan", "विवान"), ("Rudra", "रुद्र"), ("Dhruv", "ध्रुव"), ("Pranav", "प्रणव"),
]

SYNTHETIC_FIRST_NAMES_F = [
    ("Ananya", "अनन्या"), ("Diya", "दीया"), ("Priya", "प्रिया"), ("Kavya", "काव्या"),
    ("Aadhya", "आध्या"), ("Saanvi", "सान्वी"), ("Myra", "मायरा"), ("Pari", "परी"),
    ("Ira", "इरा"), ("Meera", "मीरा"), ("Nisha", "निशा"), ("Riya", "रिया"),
    ("Pooja", "पूजा"), ("Sneha", "स्नेहा"), ("Kriti", "कृति"), ("Tara", "तारा"),
]

SYNTHETIC_LAST_NAMES = [
    ("Verma", "वर्मा"), ("Yadav", "यादव"), ("Patel", "पटेल"), ("Sharma", "शर्मा"),
    ("Gupta", "गुप्ता"), ("Maurya", "मौर्य"), ("Chauhan", "चौहान"), ("Mishra", "मिश्रा"),
    ("Singh", "सिंह"), ("Kumar", "कुमार"),
]


def _month_dates(asof_date: date, n_months: int = 12) -> list[date]:
    """Return n_months monthly cycle dates ending at asof_date."""
    dates: list[date] = []
    for i in range(n_months - 1, -1, -1):
        # Step back by 30 days per cycle for clean deterministic monthly intervals
        dates.append(asof_date - timedelta(days=30 * i))
    return dates


def _season_for_month(d: date) -> str:
    m = d.month
    if m in (7, 8, 9, 10):
        return "MONSOON"
    if m in (11, 12, 1, 2):
        return "WINTER"
    return "SUMMER"


def simulate_cohort(
    cohort_name: str,
    n_children: int,
    seed: int,
    asof_date: date,
    n_wards: int = 20,
    ward_offset: int = 100,
    shifted: bool = False,
) -> tuple[dict[str, pd.DataFrame], pd.DataFrame]:
    """Simulate a longitudinal cohort (train or shifted test) + hidden truth table."""
    rng = np.random.default_rng(seed)
    cycle_dates = _month_dates(asof_date, 12)

    # Archetype probabilities calibrated to NFHS-5 UP targets:
    # wasting ~17.3%, severe wasting ~7.3%, underweight ~32.1%
    if not shifted:
        arch_probs = np.array([0.43, 0.14, 0.14, 0.06, 0.06, 0.07, 0.06, 0.04])
        migrant_base_p = 0.08
        monsoon_ill_mult = 1.0
    else:
        # Shifted test cohort: different wards, slightly higher migrant share & monsoon illness
        arch_probs = np.array([0.42, 0.14, 0.14, 0.06, 0.06, 0.07, 0.05, 0.06])
        migrant_base_p = 0.12
        monsoon_ill_mult = 1.03
    arch_probs = arch_probs / arch_probs.sum()

    wards_rows: list[dict[str, Any]] = []
    hh_rows: list[dict[str, Any]] = []
    child_rows: list[dict[str, Any]] = []
    centre_day_rows: list[dict[str, Any]] = []
    meas_rows: list[dict[str, Any]] = []
    att_rows: list[dict[str, Any]] = []
    thr_rows: list[dict[str, Any]] = []
    ill_rows: list[dict[str, Any]] = []
    imm_rows: list[dict[str, Any]] = []
    truth_rows: list[dict[str, Any]] = []

    ward_ids = [f"ward_{cohort_name}_{ward_offset + w}" for w in range(n_wards)]
    for w_idx, wid in enumerate(ward_ids):
        wards_rows.append(
            {
                "ward_id": wid,
                "village_id": f"vil_{cohort_name}_{w_idx // 5}",
                "ward_no": ward_offset + w_idx,
                "name": f"Ward {ward_offset + w_idx}",
                "name_hi": f"वार्ड {ward_offset + w_idx}",
                "is_hero": False,
                "awc_code": f"AWC_{cohort_name.upper()}_{ward_offset + w_idx}",
                "aww_user_id": f"usr_aww_{cohort_name}_{ward_offset + w_idx}",
            }
        )

    # Centre days: 24 open days per month per ward (with 2-4 closed days for holidays/training)
    cd_lookup: dict[tuple[str, int], list[tuple[str, date]]] = {}
    cd_counter = 0
    for wid in ward_ids:
        for m_idx, m_date in enumerate(cycle_dates):
            open_days: list[tuple[str, date]] = []
            for d_off in range(26):
                day_dt = m_date - timedelta(days=25 - d_off)
                is_closed = (d_off in (6, 13, 20)) or (m_idx == 4 and d_off == 10)
                cd_counter += 1
                cd_id = f"cd_{cohort_name}_{cd_counter:06d}"
                centre_day_rows.append(
                    {
                        "centre_day_id": cd_id,
                        "ward_id": wid,
                        "date": day_dt.isoformat(),
                        "open": not is_closed,
                        "close_reason": "HOLIDAY" if is_closed else None,
                    }
                )
                if not is_closed:
                    open_days.append((cd_id, day_dt))
            cd_lookup[(wid, m_idx)] = open_days

    meas_counter = 0
    att_counter = 0
    thr_counter = 0
    ill_counter = 0
    imm_counter = 0

    for c_idx in range(n_children):
        wid = ward_ids[c_idx % n_wards]
        hh_id = f"hh_{cohort_name}_{c_idx:05d}"
        chd_id = f"chd_{cohort_name}_{c_idx:05d}"
        sex = "M" if rng.random() < 0.52 else "F"
        archetype = str(rng.choice(ARCHETYPES, p=arch_probs))

        # Age at month 0 such that at month 11 (asof_date), age is 3..59 months (<= 1820 days)
        age_m_end = int(rng.integers(4, 60))
        dob = asof_date - timedelta(days=int(round(age_m_end * MONTH_DAYS)))
        lbw = bool(archetype == "lbw" or rng.random() < (0.18 if archetype != "stable" else 0.08))
        migrant_flag = bool(archetype == "seasonal_migrant" or rng.random() < migrant_base_p)
        wealth_q = int(rng.choice([1, 2, 3, 4, 5], p=[0.28, 0.26, 0.22, 0.14, 0.10]))

        fn_en, fn_hi = (
            SYNTHETIC_FIRST_NAMES_M[c_idx % len(SYNTHETIC_FIRST_NAMES_M)]
            if sex == "M"
            else SYNTHETIC_FIRST_NAMES_F[c_idx % len(SYNTHETIC_FIRST_NAMES_F)]
        )
        ln_en, ln_hi = SYNTHETIC_LAST_NAMES[(c_idx // 3) % len(SYNTHETIC_LAST_NAMES)]

        hh_rows.append(
            {
                "household_id": hh_id,
                "ward_id": wid,
                "head_name": f"Parent {ln_en}",
                "head_name_hi": f"अभिभावक {ln_hi}",
                "wealth_quintile": wealth_q,
                "migrant_season": migrant_flag,
                "sanitation_improved": bool(wealth_q >= 3 or rng.random() < 0.45),
                "water_safe": bool(wealth_q >= 2 or rng.random() < 0.6),
                "bpl_card": bool(wealth_q <= 2),
                "created_at": f"{cycle_dates[0].isoformat()}T06:00:00Z",
            }
        )
        child_rows.append(
            {
                "child_id": chd_id,
                "household_id": hh_id,
                "ward_id": wid,
                "name": f"{fn_en} {ln_en}",
                "name_hi": f"{fn_hi} {ln_hi}",
                "sex": sex,
                "dob": dob.isoformat(),
                "lbw": lbw,
                "migrant_flag": migrant_flag,
                "is_scripted": False,
                "is_practice": False,
                "enrolled_at": f"{cycle_dates[0].isoformat()}T06:00:00Z",
                "status": "ACTIVE",
            }
        )

        # Baseline constitutional z-scores by archetype (calibrated to NFHS-5 UP)
        if archetype == "stable":
            base_zh = rng.normal(-1.04, 0.72)
            base_zw = rng.normal(-0.48, 0.68)
        elif archetype == "early_drift":
            base_zh = rng.normal(-1.31, 0.68)
            base_zw = rng.normal(-1.15, 0.50)
        elif archetype == "chronic_stunting":
            base_zh = rng.normal(-2.56, 0.45)
            base_zw = rng.normal(-0.75, 0.60)
        elif archetype == "sudden_acute":
            base_zh = rng.normal(-1.16, 0.68)
            base_zw = rng.normal(-0.95, 0.60)
        elif archetype == "drift_then_recovery":
            base_zh = rng.normal(-1.36, 0.65)
            base_zw = rng.normal(-1.55, 0.48)
        elif archetype == "sam_with_complications":
            base_zh = rng.normal(-1.91, 0.60)
            base_zw = rng.normal(-3.20, 0.35)
        elif archetype == "lbw":
            base_zh = rng.normal(-1.81, 0.65)
            base_zw = rng.normal(-1.65, 0.55)
        else:  # seasonal_migrant
            base_zh = rng.normal(-1.56, 0.68)
            base_zw = rng.normal(-1.35, 0.60)
        if shifted:
            base_zh += 0.08

        # Immunisation schedule state
        vaccines_overdue = 0
        for dose in DEFAULT_UIP_SCHEDULE:
            due_dt = dob + timedelta(days=int(round(dose["due_months"] * MONTH_DAYS)))
            if due_dt <= asof_date:
                miss_p = 0.08 if archetype == "stable" else (0.28 if migrant_flag else 0.18)
                is_given = rng.random() > miss_p
                given_dt = (due_dt + timedelta(days=int(rng.integers(0, 21)))) if is_given else None
                if given_dt and given_dt > asof_date:
                    given_dt = None
                    is_given = False
                if not is_given:
                    vaccines_overdue += 1
                imm_counter += 1
                imm_rows.append(
                    {
                        "imm_id": f"imm_{cohort_name}_{imm_counter:07d}",
                        "child_id": chd_id,
                        "ward_id": wid,
                        "dose_code": dose["dose_code"],
                        "dose_name": dose["name_hi"],
                        "due_age_months": dose["due_months"],
                        "due_date": due_dt.isoformat(),
                        "given_date": given_dt.isoformat() if given_dt else None,
                        "status": "GIVEN" if is_given else "OVERDUE",
                    }
                )

        # Causal forward simulation across 12 months
        curr_zh = base_zh
        curr_zw = base_zw
        prev_len_ht = None
        sudden_month = int(rng.integers(4, 10)) if archetype == "sudden_acute" else -1
        stockout_month = int(rng.integers(2, 10)) if rng.random() < 0.08 else -1

        for m_idx, m_date in enumerate(cycle_dates):
            age_days = max(1, (m_date - dob).days)
            if age_days > 1856:
                age_days = 1856
            age_months = age_days / MONTH_DAYS
            meas_type = "LENGTH" if age_days < 731 else "HEIGHT"
            season = _season_for_month(m_date)

            # 1. Illness events this month (monsoon increases diarrhoea/fever)
            ill_prob = 0.10 if archetype == "stable" else 0.22
            if season == "MONSOON":
                ill_prob *= 1.45 * monsoon_ill_mult
            if archetype == "sam_with_complications":
                ill_prob = 0.42
            if m_idx == sudden_month:
                ill_prob = 0.95

            has_diarrhoea = False
            has_fever = False
            if rng.random() < ill_prob:
                ill_type = "DIARRHOEA" if (season == "MONSOON" and rng.random() < 0.55) else str(rng.choice(ILLNESS_TYPES))
                if ill_type == "DIARRHOEA":
                    has_diarrhoea = True
                if ill_type == "FEVER":
                    has_fever = True
                ill_counter += 1
                ill_rows.append(
                    {
                        "illness_id": f"ill_{cohort_name}_{ill_counter:07d}",
                        "child_id": chd_id,
                        "ward_id": wid,
                        "month_idx": m_idx,
                        "onset_date": (m_date - timedelta(days=int(rng.integers(1, 14)))).isoformat(),
                        "illness_type": ill_type,
                        "duration_days": int(rng.integers(2, 8)),
                        "severity": "SEVERE" if archetype == "sam_with_complications" and rng.random() < 0.4 else "MODERATE",
                        "treated": bool(rng.random() < 0.72),
                    }
                )

            # 2. THR (6m..36m) and HCM attendance (36m..72m)
            thr_missed_family = False
            if 6 <= age_months < 36:
                is_stockout = m_idx == stockout_month
                family_miss_p = 0.08 if archetype == "stable" else (0.28 if migrant_flag else 0.18)
                if is_stockout:
                    distributed = False
                    miss_reason = "STOCKOUT"
                elif rng.random() < family_miss_p:
                    distributed = False
                    miss_reason = "MIGRATED" if migrant_flag and rng.random() < 0.6 else "FAMILY_ABSENT"
                    thr_missed_family = True
                else:
                    distributed = True
                    miss_reason = None
                thr_counter += 1
                thr_rows.append(
                    {
                        "thr_id": f"thr_{cohort_name}_{thr_counter:07d}",
                        "child_id": chd_id,
                        "ward_id": wid,
                        "month_idx": m_idx,
                        "distribution_date": m_date.isoformat(),
                        "distributed": distributed,
                        "packets_given": 4 if distributed else 0,
                        "miss_reason": miss_reason,
                    }
                )

            hcm_missed_month = False
            if age_months >= 36:
                open_days = cd_lookup[(wid, m_idx)]
                # Sample 5 representative centre days per child per month for compact storage
                sampled_days = open_days[-5:] if len(open_days) >= 5 else open_days
                att_p = 0.88 if archetype == "stable" else (0.58 if migrant_flag else 0.72)
                absent_cnt = 0
                for cd_id, cd_dt in sampled_days:
                    present = bool(rng.random() < att_p)
                    if not present:
                        absent_cnt += 1
                    att_counter += 1
                    att_rows.append(
                        {
                            "attendance_id": f"att_{cohort_name}_{att_counter:07d}",
                            "child_id": chd_id,
                            "ward_id": wid,
                            "centre_day_id": cd_id,
                            "date": cd_dt.isoformat(),
                            "present": present,
                            "hcm_served": present,
                        }
                    )
                if absent_cnt >= 3:
                    hcm_missed_month = True

            # 3. Causal z-score evolution
            drift_delta = 0.0
            if archetype == "early_drift":
                drift_delta = -0.07 if m_idx >= 3 else -0.01
            elif archetype == "drift_then_recovery":
                drift_delta = -0.10 if m_idx < 6 else 0.20
            elif archetype == "sudden_acute" and m_idx >= sudden_month:
                drift_delta = -0.70 if m_idx == sudden_month else -0.05
            elif archetype == "sam_with_complications":
                drift_delta = -0.04
            elif archetype == "seasonal_migrant" and season == "MONSOON":
                drift_delta = -0.14
            else:
                drift_delta = rng.normal(0.0, 0.04)

            # Causal penalties from observable exposures (with homeostatic recovery)
            if has_diarrhoea:
                drift_delta -= 0.25
            if has_fever:
                drift_delta -= 0.12
            if thr_missed_family or hcm_missed_month:
                drift_delta -= 0.09
            if vaccines_overdue >= 2:
                drift_delta -= 0.02
            if lbw and age_months < 12:
                drift_delta -= 0.03

            # Homeostatic mean-reversion keeps population prevalence stable over 12m
            curr_zw = float(np.clip(curr_zw + drift_delta + 0.22 * (base_zw - curr_zw), -4.5, 2.5))
            curr_zh = float(np.clip(curr_zh + rng.normal(0.0, 0.02) + 0.05 * (base_zh - curr_zh), -4.2, 2.2))

            # Convert true z_hfa -> len_ht_cm (monotonic non-shrinking!)
            L_h, M_h, S_h = lms_median_height_for_age(sex, age_days)
            true_len_ht = float(inverse_lms(curr_zh, L_h, M_h, S_h))
            true_len_ht = float(np.clip(true_len_ht, 45.0 if meas_type == "LENGTH" else 65.0, 118.0))
            if prev_len_ht is not None and true_len_ht < prev_len_ht:
                true_len_ht = prev_len_ht + 0.2
            prev_len_ht = true_len_ht

            # Convert true z_wfh -> weight_kg
            L_w, M_w, S_w = lms_weight_for_len_ht(true_len_ht, sex, age_days)
            true_wt = float(inverse_lms(curr_zw, L_w, M_w, S_w))
            true_wt = max(1.8, true_wt)

            # Observed rounded measurements (with tiny non-corrupting measurement precision noise)
            obs_len_ht = round(max(45.0 if meas_type == "LENGTH" else 65.0, min(119.0, true_len_ht)), 1)
            obs_wt = round(max(1.8, true_wt + float(rng.normal(0.0, 0.05))), 1)

            if age_months >= 6:
                muac_base = 14.2 + 0.65 * curr_zw + 0.015 * min(age_months, 36)
                obs_muac = round(float(np.clip(muac_base + rng.normal(0.0, 0.15), 9.5, 18.5)), 1)
            else:
                obs_muac = float("nan")

            oedema = bool(archetype == "sam_with_complications" and curr_zw < -3.2 and rng.random() < 0.25)

            # Exact WHO z-scores from observed anthropometry
            zw = z_wfh(obs_wt, obs_len_ht, sex, age_days, meas_type)
            zwa = z_wfa(obs_wt, sex, age_days)
            zha = z_hfa(obs_len_ht, sex, age_days, meas_type)
            zmu = z_muac(obs_muac, sex, age_days) if not np.isnan(obs_muac) else float("nan")
            l1 = classify_l1(zw, obs_muac, oedema, age_months)
            tier = "RED" if l1 == "SAM" else ("YELLOW" if (l1 == "MAM" or zw < -1.5) else "GREEN")

            meas_counter += 1
            meas_rows.append(
                {
                    "meas_id": f"meas_{cohort_name}_{meas_counter:07d}",
                    "child_id": chd_id,
                    "ward_id": wid,
                    "month_idx": m_idx,
                    "measured_at": f"{m_date.isoformat()}T09:30:00Z",
                    "age_days": age_days,
                    "age_months": round(age_months, 1),
                    "weight_kg": obs_wt,
                    "len_ht_cm": obs_len_ht,
                    "meas_type": meas_type,
                    "muac_cm": obs_muac,
                    "oedema": oedema,
                    "z_wfh": round(zw, 4),
                    "z_wfa": round(zwa, 4),
                    "z_hfa": round(zha, 4),
                    "z_muac": round(zmu, 4) if not np.isnan(zmu) else float("nan"),
                    "l1_class": l1,
                    "tier": tier,
                    "is_scripted": False,
                    "is_practice": False,
                }
            )
            truth_rows.append(
                {
                    "cohort": cohort_name,
                    "child_id": chd_id,
                    "month": m_idx,
                    "true_wfh_z": round(curr_zw, 4),
                    "true_weight": round(true_wt, 2),
                    "archetype": archetype,
                }
            )

    tables = {
        "ward": pd.DataFrame(wards_rows),
        "households": pd.DataFrame(hh_rows),
        "children": pd.DataFrame(child_rows),
        "centre_day": pd.DataFrame(centre_day_rows),
        "measurements": pd.DataFrame(meas_rows),
        "attendance": pd.DataFrame(att_rows),
        "thr": pd.DataFrame(thr_rows),
        "illness": pd.DataFrame(ill_rows),
        "immunisation": pd.DataFrame(imm_rows),
    }
    truth_df = pd.DataFrame(truth_rows)
    return tables, truth_df
