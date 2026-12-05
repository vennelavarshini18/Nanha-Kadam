"""Generate the 5-ward, 200-child Sample Gram village cohort and injected error log."""

from __future__ import annotations

import json
from datetime import date, timedelta
from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd

from datagen.cohort_sim import (
    DEFAULT_UIP_SCHEDULE,
    SYNTHETIC_FIRST_NAMES_F,
    SYNTHETIC_FIRST_NAMES_M,
    SYNTHETIC_LAST_NAMES,
    _month_dates,
    _season_for_month,
)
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

PROJECT_ROOT = Path(__file__).resolve().parent.parent

WARD_COUNTS = {1: 38, 2: 42, 3: 45, 4: 36, 5: 39}

# Exact Ward 3 condition assignment for 45 non-scripted children:
# 22 stable, 10 early_drift, 3 MAM, 2 SAM, 4 drift_then_recovery, 2 sudden_acute, 1 chronic_stunting, 1 error
WARD3_CONDITIONS = (
    ["stable"] * 22
    + ["early_drift"] * 10
    + ["mam"] * 3
    + ["sam"] * 2
    + ["drift_then_recovery"] * 4
    + ["sudden_acute"] * 2
    + ["chronic_stunting"] * 1
    + ["error_case"] * 1
)

# Exact Ward 3 age breakdown (months on asof):
# 29 aged 3-6y (36..58m), 16 aged 0-3y (2 <6m, 4 6-12m, 6 12-24m, 4 24-36m)
WARD3_AGES_MONTHS = (
    [3.5, 5.0]  # 2 under 6m
    + [7.0, 8.5, 10.0, 11.5]  # 4 aged 6-12m
    + [13.0, 15.0, 17.0, 19.0, 21.0, 23.0]  # 6 aged 12-24m
    + [25.0, 28.0, 31.0, 34.0]  # 4 aged 24-36m
    + [37.0 + (i % 20) for i in range(29)]  # 29 aged 3-6y (within WHO 0-60m tables)
)


def _load_json_if_exists(path: Path) -> Any | None:
    if path.exists():
        return json.loads(path.read_text(encoding="utf-8"))
    return None


def _default_scripted_cast() -> list[dict[str, Any]]:
    return [
        {"child_id": "chd_scripted_aarav", "name": "Aarav", "name_hi": "आरव", "sex": "M", "age_months": 14.0, "ward_no": 3, "scenario": "early_drift"},
        {"child_id": "chd_scripted_priya", "name": "Priya", "name_hi": "प्रिया", "sex": "F", "age_months": 8.0, "ward_no": 3, "scenario": "sam_recovery"},
        {"child_id": "chd_scripted_rohan", "name": "Rohan", "name_hi": "रोहन", "sex": "M", "age_months": 44.0, "ward_no": 3, "scenario": "missed_hcm_5d"},
        {"child_id": "chd_scripted_kabir", "name": "Kabir", "name_hi": "कबीर", "sex": "M", "age_months": 20.0, "ward_no": 3, "scenario": "mam"},
        {"child_id": "chd_scripted_meera", "name": "Meera", "name_hi": "मीरा", "sex": "F", "age_months": 16.0, "ward_no": 3, "scenario": "recovered"},
        {"child_id": "chd_scripted_seema", "name": "Seema", "name_hi": "सीमा", "sex": "F", "age_months": 30.0, "ward_no": 3, "scenario": "stable"},
        {"child_id": "chd_scripted_ramesh", "name": "Ramesh", "name_hi": "रमेश", "sex": "M", "age_months": 48.0, "ward_no": 4, "scenario": "nrc_referral"},
        {"child_id": "chd_scripted_typo", "name": "Ansh", "name_hi": "अंश", "sex": "M", "age_months": 11.0, "ward_no": 3, "scenario": "typo_68_62"},
    ]


def generate_village(seed: int, asof_date: date) -> tuple[dict[str, pd.DataFrame], pd.DataFrame, pd.DataFrame]:
    """Generate the 17 Sample Gram village tables, hidden truth rows, and errors.parquet."""
    rng = np.random.default_rng(seed)
    cycle_dates = _month_dates(asof_date, 12)
    uip_schedule = _load_json_if_exists(PROJECT_ROOT / "content" / "uip_schedule.json") or DEFAULT_UIP_SCHEDULE
    demo_scenarios = _load_json_if_exists(PROJECT_ROOT / "content" / "demo_scenarios.json")

    village_id = "vil_sample_gram"
    village_df = pd.DataFrame(
        [
            {
                "village_id": village_id,
                "name": "Sample Gram",
                "name_hi": "सैंपल ग्राम",
                "block": "Sample Block",
                "district": "Sample District",
                "state": "Uttar Pradesh",
            }
        ]
    )

    # Users: 5 AWWs (Ward 5 untrained) + 1 Mukhya Sevika
    users_rows: list[dict[str, Any]] = []
    ward_rows: list[dict[str, Any]] = []
    facility_rows: list[dict[str, Any]] = []
    training_rows: list[dict[str, Any]] = []

    for w_no in range(1, 6):
        wid = f"ward_{w_no}"
        aww_id = f"usr_aww_{w_no}"
        trained = w_no != 5
        users_rows.append(
            {
                "user_id": aww_id,
                "role": "AWW",
                "name": f"AWW Ward {w_no}",
                "name_hi": f"आंगनवाड़ी कार्यकर्ता वार्ड {w_no}",
                "ward_id": wid,
                "training_status": "COMPLETED" if trained else "IN_PROGRESS",
                "abhyas_completed": trained,
                "phone_masked": f"XXXXXX10{w_no}0",
            }
        )
        ward_rows.append(
            {
                "ward_id": wid,
                "village_id": village_id,
                "ward_no": w_no,
                "name": f"Ward {w_no}",
                "name_hi": f"वार्ड {w_no}",
                "is_hero": w_no == 3,
                "awc_code": f"AWC_SG_0{w_no}",
                "aww_user_id": aww_id,
            }
        )
        facility_rows.append(
            {
                "facility_id": f"fac_awc_{w_no}",
                "facility_type": "AWC",
                "name": f"AWC Ward {w_no}",
                "name_hi": f"आंगनवाड़ी केंद्र वार्ड {w_no}",
                "ward_id": wid,
                "village_id": village_id,
                "capacity_beds": 0,
            }
        )
        for mod_idx, (m_code, m_name) in enumerate(
            [
                ("MOD_ANTHRO", "Anthropometry Accuracy"),
                ("MOD_EARLY_DRIFT", "Early Drift Recognition"),
                ("MOD_ABHYAS", "Abhyas Practice Cases"),
            ],
            start=1,
        ):
            mod_done = trained or (mod_idx == 1)
            training_rows.append(
                {
                    "training_id": f"trn_{w_no}_{mod_idx}",
                    "user_id": aww_id,
                    "ward_id": wid,
                    "module_code": m_code,
                    "module_name": m_name,
                    "status": "COMPLETED" if mod_done else "IN_PROGRESS",
                    "score_pct": 92.0 if mod_done else 45.0,
                    "completed_at": f"{cycle_dates[2].isoformat()}T11:00:00Z" if mod_done else None,
                }
            )

    users_rows.append(
        {
            "user_id": "usr_sup_01",
            "role": "SUPERVISOR",
            "name": "Mukhya Sevika",
            "name_hi": "मुख्य सेविका",
            "ward_id": None,
            "training_status": "COMPLETED",
            "abhyas_completed": True,
            "phone_masked": "XXXXXX9900",
        }
    )
    facility_rows.extend(
        [
            {
                "facility_id": "fac_nrc_01",
                "facility_type": "NRC",
                "name": "District NRC",
                "name_hi": "जिला पोषण पुनर्वास केंद्र",
                "ward_id": None,
                "village_id": village_id,
                "capacity_beds": 20,
            },
            {
                "facility_id": "fac_phc_01",
                "facility_type": "PHC",
                "name": "Block PHC",
                "name_hi": "प्राथमिक स्वास्थ्य केंद्र",
                "ward_id": None,
                "village_id": village_id,
                "capacity_beds": 10,
            },
        ]
    )

    # Centre days for all 5 wards across 12 months
    centre_day_rows: list[dict[str, Any]] = []
    cd_lookup: dict[tuple[str, int], list[tuple[str, date]]] = {}
    asof_cd_lookup: dict[str, str] = {}
    cd_counter = 0
    for w_no in range(1, 6):
        wid = f"ward_{w_no}"
        for m_idx, m_date in enumerate(cycle_dates):
            open_days: list[tuple[str, date]] = []
            for d_off in range(26):
                day_dt = m_date - timedelta(days=25 - d_off)
                # Ensure asof_date (d_off == 25, m_idx == 11) is always open
                is_closed = (d_off in (6, 13, 20)) or (m_idx == 4 and d_off == 10)
                cd_counter += 1
                cd_id = f"cd_vil_{cd_counter:05d}"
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
                    if day_dt == asof_date:
                        asof_cd_lookup[wid] = cd_id
            cd_lookup[(wid, m_idx)] = open_days

    hh_rows: list[dict[str, Any]] = []
    child_rows: list[dict[str, Any]] = []
    meas_rows: list[dict[str, Any]] = []
    att_rows: list[dict[str, Any]] = []
    thr_rows: list[dict[str, Any]] = []
    thr_stock_rows: list[dict[str, Any]] = []
    ill_rows: list[dict[str, Any]] = []
    imm_rows: list[dict[str, Any]] = []
    visit_rows: list[dict[str, Any]] = []
    note_rows: list[dict[str, Any]] = []
    ref_rows: list[dict[str, Any]] = []
    truth_rows: list[dict[str, Any]] = []

    meas_counter = 0
    att_counter = 0
    thr_counter = 0
    ill_counter = 0
    imm_counter = 0
    vis_counter = 0
    note_counter = 0
    ref_counter = 0
    child_seq = 0

    # Assign Ward 3 conditions paired with ages (ensure SAM/error/0-3y make clinical sense)
    w3_ages = list(WARD3_AGES_MONTHS)
    w3_conds = list(WARD3_CONDITIONS)
    # Put error_case on an infant (~11.5m) so 68.0 -> 62.0 cm length typo is realistic,
    # and put SAM/MAM across 0-3y & 3-6y naturally
    rng_w3 = np.random.default_rng(seed + 3)
    rng_w3.shuffle(w3_conds)
    # Swap error_case to index 5 (11.5m) so its clean length is ~68.0 cm
    err_idx = w3_conds.index("error_case")
    w3_conds[err_idx], w3_conds[5] = w3_conds[5], w3_conds[err_idx]

    # Track Ward 3 3-6y attendance on asof_date to hit exact 28/29
    w3_3to6_seen = 0
    # Track 2 open NRC referrals: 1 in Ward 3 (complicated SAM), 1 in Ward 4 (SAM)
    w3_nrc_assigned = False
    w4_nrc_assigned = False

    def _build_child_spec(w_no: int, idx_in_ward: int) -> tuple[float, str]:
        if w_no == 3:
            return w3_ages[idx_in_ward], w3_conds[idx_in_ward]
        # Other wards: keep early_drift <= 3 (well under 15% and <5), 1 SAM in Ward 4 for open NRC
        age_m = float(rng.integers(5, 58))
        if w_no == 4 and idx_in_ward == 0:
            return 18.0, "sam"
        if idx_in_ward < 3:
            return age_m, "early_drift"
        if idx_in_ward < 6:
            return age_m, "mam"
        if idx_in_ward == 6 and w_no in (1, 2):
            return age_m, "chronic_stunting"
        return age_m, "stable"

    # Build 200 non-scripted children + scripted cast
    all_specs: list[dict[str, Any]] = []
    for w_no in range(1, 6):
        for i in range(WARD_COUNTS[w_no]):
            age_m, cond = _build_child_spec(w_no, i)
            child_seq += 1
            all_specs.append(
                {
                    "child_id": f"chd_vil_{child_seq:04d}",
                    "ward_no": w_no,
                    "age_months_asof": age_m,
                    "cond": cond,
                    "is_scripted": False,
                    "name": None,
                    "name_hi": None,
                    "sex": None,
                }
            )

    scripted_raw = (
        demo_scenarios.get("scripted_cast", [])
        if isinstance(demo_scenarios, dict)
        else (demo_scenarios if isinstance(demo_scenarios, list) else [])
    )
    scripted_list = scripted_raw or _default_scripted_cast()
    for sc in scripted_list:
        raw_wid = str(sc.get("ward_id", ""))
        w_no = int(sc["ward_no"]) if "ward_no" in sc else (int(raw_wid.split("_")[-1]) if raw_wid.split("_")[-1].isdigit() else 3)
        all_specs.append(
            {
                "child_id": sc.get("child_id", f"chd_scripted_{len(all_specs)}"),
                "ward_no": w_no,
                "age_months_asof": float(sc.get("age_months", 14.0)),
                "cond": str(sc.get("scenario", sc.get("role_in_demo", "early_drift"))),
                "is_scripted": True,
                "name": sc.get("name", "Scripted Child"),
                "name_hi": sc.get("name_hi", "डेमो बच्चा"),
                "sex": sc.get("sex", "M"),
            }
        )

    for idx, spec in enumerate(all_specs):
        w_no = spec["ward_no"]
        wid = f"ward_{w_no}"
        chd_id = spec["child_id"]
        hh_id = f"hh_vil_{idx + 1:04d}"
        sex = spec["sex"] or ("M" if rng.random() < 0.5 else "F")
        cond = spec["cond"]
        is_scripted = bool(spec["is_scripted"])
        age_m_asof = spec["age_months_asof"]
        dob = asof_date - timedelta(days=int(round(age_m_asof * MONTH_DAYS)))

        fn_en, fn_hi = (
            SYNTHETIC_FIRST_NAMES_M[idx % len(SYNTHETIC_FIRST_NAMES_M)]
            if sex == "M"
            else SYNTHETIC_FIRST_NAMES_F[idx % len(SYNTHETIC_FIRST_NAMES_F)]
        )
        ln_en, ln_hi = SYNTHETIC_LAST_NAMES[(idx // 2) % len(SYNTHETIC_LAST_NAMES)]
        chd_name = spec["name"] or f"{fn_en} {ln_en}"
        chd_name_hi = spec["name_hi"] or f"{fn_hi} {ln_hi}"

        wealth_q = int(rng.choice([1, 2, 3, 4, 5], p=[0.25, 0.25, 0.25, 0.15, 0.10]))
        migrant_flag = bool(cond in ("early_drift", "mam") and rng.random() < 0.25)
        lbw = bool(cond in ("sam", "chronic_stunting") or rng.random() < 0.12)

        hh_rows.append(
            {
                "household_id": hh_id,
                "ward_id": wid,
                "head_name": f"Parent {ln_en}",
                "head_name_hi": f"अभिभावक {ln_hi}",
                "wealth_quintile": wealth_q,
                "migrant_season": migrant_flag,
                "sanitation_improved": bool(wealth_q >= 3),
                "water_safe": bool(wealth_q >= 2),
                "bpl_card": bool(wealth_q <= 2),
                "created_at": f"{cycle_dates[0].isoformat()}T06:00:00Z",
            }
        )
        child_rows.append(
            {
                "child_id": chd_id,
                "household_id": hh_id,
                "ward_id": wid,
                "name": chd_name,
                "name_hi": chd_name_hi,
                "sex": sex,
                "dob": dob.isoformat(),
                "lbw": lbw,
                "migrant_flag": migrant_flag,
                "is_scripted": is_scripted,
                "is_practice": False,
                "enrolled_at": f"{cycle_dates[0].isoformat()}T06:00:00Z",
                "status": "ACTIVE",
            }
        )

        # Immunisation
        for dose in uip_schedule:
            due_age_m = dose.get("due_months", dose.get("due_age_months", 0))
            due_days = int(dose["due_days"]) if "due_days" in dose else int(round(due_age_m * MONTH_DAYS))
            due_dt = dob + timedelta(days=due_days)
            if due_dt <= asof_date:
                is_given = cond == "stable" or rng.random() < 0.80
                given_dt = (due_dt + timedelta(days=int(rng.integers(0, 15)))) if is_given else None
                if given_dt and given_dt > asof_date:
                    given_dt = None
                    is_given = False
                imm_counter += 1
                imm_rows.append(
                    {
                        "imm_id": f"imm_vil_{imm_counter:05d}",
                        "child_id": chd_id,
                        "ward_id": wid,
                        "dose_code": dose["dose_code"],
                        "dose_name": dose["name_hi"],
                        "due_age_months": due_age_m,
                        "due_date": due_dt.isoformat(),
                        "given_date": given_dt.isoformat() if given_dt else None,
                        "status": "GIVEN" if is_given else "OVERDUE",
                    }
                )

        # Track whether this 3-6y Ward 3 child is the 1 absent child on asof_date
        is_w3_3to6_nonscripted = (w_no == 3) and (not is_scripted) and (age_m_asof >= 36.0)
        absent_on_asof = False
        if is_w3_3to6_nonscripted:
            w3_3to6_seen += 1
            if w3_3to6_seen == 29:
                absent_on_asof = True

        # Determine target z_wfh & z_hfa trajectory per condition
        prev_len_ht = None
        for m_idx, m_date in enumerate(cycle_dates):
            if m_date < dob:
                continue
            age_days = max(1, min(1856, (m_date - dob).days))
            age_months = age_days / MONTH_DAYS
            meas_type = "LENGTH" if age_days < 731 else "HEIGHT"
            season = _season_for_month(m_date)

            # Target z-scores by condition & month
            if cond in ("stable", "error_case"):
                target_zh = -0.6 + rng.normal(0.0, 0.03)
                target_zw = -0.3 + rng.normal(0.0, 0.05)
                tier_override = "GREEN"
            elif cond == "early_drift":
                target_zh = -0.9
                # Drifts from -0.6 down to -1.75 (still >= -2.0 NORMAL, L2 YELLOW!)
                target_zw = -0.6 - 0.105 * m_idx
                tier_override = "YELLOW" if m_idx == 11 else None
            elif cond == "mam":
                target_zh = -1.2
                target_zw = -2.35 + rng.normal(0.0, 0.04)
                tier_override = "YELLOW" if m_idx == 11 else None
            elif cond == "sam":
                target_zh = -1.6
                target_zw = -3.35 if (w_no == 3 and not w3_nrc_assigned) or m_idx < 10 else -3.15
                tier_override = "RED" if m_idx == 11 else None
            elif cond == "drift_then_recovery":
                target_zh = -0.8
                # Dipped in months 3..6, recovered cleanly to GREEN by month 11
                target_zw = -1.85 if 3 <= m_idx <= 6 else (-0.45 if m_idx >= 10 else -1.1)
                tier_override = "GREEN" if m_idx == 11 else None
            elif cond == "sudden_acute":
                target_zh = -0.9
                target_zw = -2.45 if m_idx >= 10 else -0.5
                tier_override = "RED" if m_idx == 11 else None
            elif cond == "chronic_stunting":
                target_zh = -2.45
                target_zw = -0.4
                tier_override = "GREEN" if m_idx == 11 else None
            else:
                target_zh = -0.8
                target_zw = -0.6
                tier_override = None

            L_h, M_h, S_h = lms_median_height_for_age(sex, age_days)
            len_ht = float(inverse_lms(target_zh, L_h, M_h, S_h))
            len_ht = float(np.clip(len_ht, 45.0 if meas_type == "LENGTH" else 65.0, 118.0))
            if cond == "error_case" and m_idx == 11:
                len_ht = 68.0  # Clean value for the 68.0 -> 62.0 cm typo child
            if prev_len_ht is not None and len_ht < prev_len_ht:
                len_ht = prev_len_ht + 0.2
            prev_len_ht = len_ht
            obs_len_ht = round(len_ht, 1)

            L_w, M_w, S_w = lms_weight_for_len_ht(obs_len_ht, sex, age_days)
            wt = max(2.0, float(inverse_lms(target_zw, L_w, M_w, S_w)))
            obs_wt = round(wt, 1)

            if age_months >= 6:
                if cond == "sam":
                    obs_muac = 11.2
                elif cond == "mam":
                    obs_muac = 12.1
                else:
                    obs_muac = round(float(np.clip(14.0 + 0.55 * target_zw, 12.6, 17.0)), 1)
            else:
                obs_muac = float("nan")

            oedema = bool(cond == "sam" and w_no == 3 and not w3_nrc_assigned and m_idx == 11)
            zw = z_wfh(obs_wt, obs_len_ht, sex, age_days, meas_type)
            zwa = z_wfa(obs_wt, sex, age_days)
            zha = z_hfa(obs_len_ht, sex, age_days, meas_type)
            zmu = z_muac(obs_muac, sex, age_days) if not np.isnan(obs_muac) else float("nan")
            l1 = classify_l1(zw, obs_muac, oedema, age_months)
            tier = tier_override or ("RED" if l1 == "SAM" else ("YELLOW" if (l1 == "MAM" or zw < -1.5) else "GREEN"))

            meas_counter += 1
            meas_id = f"meas_vil_{meas_counter:05d}"
            meas_rows.append(
                {
                    "meas_id": meas_id,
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
                    "is_scripted": is_scripted,
                    "is_practice": False,
                    "_cond": cond,
                }
            )
            truth_rows.append(
                {
                    "cohort": "village",
                    "child_id": chd_id,
                    "month": m_idx,
                    "true_wfh_z": round(target_zw, 4),
                    "true_weight": round(wt, 2),
                    "archetype": cond,
                }
            )

            # Illness: Ward 3 monsoon diarrhoea wave in months 10-11
            w3_wave = (w_no == 3) and (m_idx in (10, 11)) and (cond in ("early_drift", "sudden_acute", "mam"))
            if w3_wave or (cond == "sudden_acute" and m_idx == 10) or (rng.random() < (0.14 if season == "MONSOON" else 0.08)):
                ill_counter += 1
                ill_rows.append(
                    {
                        "illness_id": f"ill_vil_{ill_counter:05d}",
                        "child_id": chd_id,
                        "ward_id": wid,
                        "month_idx": m_idx,
                        "onset_date": (m_date - timedelta(days=int(rng.integers(1, 10)))).isoformat(),
                        "illness_type": "DIARRHOEA" if (w3_wave or cond == "sudden_acute") else "FEVER",
                        "duration_days": int(rng.integers(3, 7)),
                        "severity": "MODERATE",
                        "treated": True,
                    }
                )

            # THR for 6m..36m: Ward 3 localized stockout in months 10-11
            if 6 <= age_months < 36:
                if w_no == 3 and m_idx in (10, 11):
                    distributed = False
                    miss_reason = "STOCKOUT"
                elif cond in ("early_drift", "mam") and rng.random() < 0.25:
                    distributed = False
                    miss_reason = "FAMILY_ABSENT"
                else:
                    distributed = True
                    miss_reason = None
                thr_counter += 1
                thr_rows.append(
                    {
                        "thr_id": f"thr_vil_{thr_counter:05d}",
                        "child_id": chd_id,
                        "ward_id": wid,
                        "month_idx": m_idx,
                        "distribution_date": m_date.isoformat(),
                        "distributed": distributed,
                        "packets_given": 4 if distributed else 0,
                        "miss_reason": miss_reason,
                    }
                )

            # HCM attendance for 3-6y (only on open centre days!)
            if age_months >= 36:
                open_days = cd_lookup[(wid, m_idx)]
                for cd_id, cd_dt in open_days[-5:]:
                    if cd_dt == asof_date and is_w3_3to6_nonscripted:
                        present = not absent_on_asof
                    elif cond == "missed_hcm_5d" and m_idx == 11:
                        present = False
                    else:
                        present = bool(rng.random() < (0.90 if cond == "stable" else 0.72))
                    att_counter += 1
                    att_rows.append(
                        {
                            "attendance_id": f"att_vil_{att_counter:05d}",
                            "child_id": chd_id,
                            "ward_id": wid,
                            "centre_day_id": cd_id,
                            "date": cd_dt.isoformat(),
                            "present": present,
                            "hcm_served": present,
                        }
                    )

        # Open NRC referrals: exactly 2 across village (1 in Ward 3, 1 in Ward 4)
        if not is_scripted and cond == "sam":
            if w_no == 3 and not w3_nrc_assigned:
                w3_nrc_assigned = True
                ref_counter += 1
                ref_rows.append(
                    {
                        "referral_id": f"ref_vil_{ref_counter:04d}",
                        "child_id": chd_id,
                        "ward_id": wid,
                        "facility_id": "fac_nrc_01",
                        "referred_at": f"{cycle_dates[10].isoformat()}T10:00:00Z",
                        "reason_code": "SAM_WITH_COMPLICATIONS",
                        "status": "OPEN",
                        "closed_at": None,
                    }
                )
            elif w_no == 4 and not w4_nrc_assigned:
                w4_nrc_assigned = True
                ref_counter += 1
                ref_rows.append(
                    {
                        "referral_id": f"ref_vil_{ref_counter:04d}",
                        "child_id": chd_id,
                        "ward_id": wid,
                        "facility_id": "fac_nrc_01",
                        "referred_at": f"{cycle_dates[10].isoformat()}T11:30:00Z",
                        "reason_code": "SAM_PERSISTENT",
                        "status": "OPEN",
                        "closed_at": None,
                    }
                )

        # Visits & ASHA notes for flagged / recovered children
        if cond in ("early_drift", "mam", "sam", "drift_then_recovery"):
            vis_counter += 1
            visit_rows.append(
                {
                    "visit_id": f"vis_vil_{vis_counter:05d}",
                    "child_id": chd_id,
                    "ward_id": wid,
                    "user_id": f"usr_aww_{w_no}",
                    "visit_date": cycle_dates[10].isoformat(),
                    "visit_type": "HOME_VISIT",
                    "outcome": "RECOVERING" if cond == "drift_then_recovery" else "COUNSELED",
                }
            )
            note_counter += 1
            note_rows.append(
                {
                    "note_id": f"note_vil_{note_counter:05d}",
                    "child_id": chd_id,
                    "ward_id": wid,
                    "author_user_id": f"usr_aww_{w_no}",
                    "created_at": f"{cycle_dates[10].isoformat()}T14:00:00Z",
                    "note_type": "TEXT",
                    "note_text_hi": "गृह भेंट की गई, पोषण परामर्श दिया गया।",
                }
            )

    # THR stock table
    stock_counter = 0
    for w_no in range(1, 6):
        wid = f"ward_{w_no}"
        for m_idx, m_date in enumerate(cycle_dates):
            stock_counter += 1
            is_stockout = (w_no == 3) and (m_idx in (10, 11))
            thr_stock_rows.append(
                {
                    "stock_id": f"stk_vil_{stock_counter:04d}",
                    "ward_id": wid,
                    "month_idx": m_idx,
                    "date": m_date.isoformat(),
                    "opening_packets": 0 if is_stockout else 120,
                    "received_packets": 0 if is_stockout else 100,
                    "distributed_packets": 0 if is_stockout else 95,
                    "closing_packets": 0 if is_stockout else 125,
                    "stockout_flag": is_stockout,
                }
            )

    meas_df = pd.DataFrame(meas_rows)

    # Error injection pass -> /data/synth/errors.parquet
    error_rows: list[dict[str, Any]] = []
    err_counter = 0

    def _inject_error(row_idx: int, error_type: str, field: str, corrupted_val: Any) -> None:
        nonlocal err_counter
        err_counter += 1
        clean_val = meas_df.at[row_idx, field]
        meas_df.at[row_idx, field] = corrupted_val
        error_rows.append(
            {
                "error_id": f"err_{err_counter:04d}",
                "meas_id": meas_df.at[row_idx, "meas_id"],
                "child_id": meas_df.at[row_idx, "child_id"],
                "ward_id": meas_df.at[row_idx, "ward_id"],
                "error_type": error_type,
                "field": field,
                "clean_value": str(clean_val),
                "corrupted_value": str(corrupted_val),
                "entered_at": str(meas_df.at[row_idx, "measured_at"]),
            }
        )

    # 1. Deliberate Ward 3 error_case (68.0 -> 62.0 cm) on month_idx 11
    w3_err_mask = (meas_df["ward_id"] == "ward_3") & (meas_df["_cond"] == "error_case") & (meas_df["month_idx"] == 11) & (~meas_df["is_scripted"])
    w3_err_indices = meas_df.index[w3_err_mask].tolist()
    if w3_err_indices:
        _inject_error(w3_err_indices[0], "SHRINKING_HEIGHT", "len_ht_cm", 62.0)

    # 2. Second deliberate error in Ward 3 (earlier month terminal digit heaping)
    w3_other = meas_df.index[(meas_df["ward_id"] == "ward_3") & (meas_df["month_idx"] == 5) & (~meas_df["is_scripted"]) & (meas_df["_cond"] == "stable")].tolist()
    if w3_other:
        clean_w = float(meas_df.at[w3_other[0], "weight_kg"])
        _inject_error(w3_other[0], "TERMINAL_DIGIT_HEAPING", "weight_kg", round(clean_w, 0))

    # 3. Concentrate ~3-5% errors in Ward 5 (untrained AWW) covering all 5 error types
    w5_candidates = meas_df.index[(meas_df["ward_id"] == "ward_5") & (~meas_df["is_scripted"]) & (meas_df["month_idx"] < 11)].tolist()
    rng.shuffle(w5_candidates)
    n_w5_errors = min(len(w5_candidates), max(15, int(0.035 * len(meas_df))))
    w5_error_types = ["DECIMAL_SHIFT", "SHRINKING_HEIGHT", "IMPOSSIBLE_RANGE", "SAME_MINUTE_BATCH", "TERMINAL_DIGIT_HEAPING"]

    for i in range(n_w5_errors):
        ridx = w5_candidates[i]
        etype = w5_error_types[i % len(w5_error_types)]
        if etype == "DECIMAL_SHIFT":
            _inject_error(ridx, etype, "weight_kg", round(float(meas_df.at[ridx, "weight_kg"]) * 10.0, 1))
        elif etype == "SHRINKING_HEIGHT":
            _inject_error(ridx, etype, "len_ht_cm", round(float(meas_df.at[ridx, "len_ht_cm"]) - 5.5, 1))
        elif etype == "IMPOSSIBLE_RANGE":
            _inject_error(ridx, etype, "len_ht_cm", 145.0)
        elif etype == "SAME_MINUTE_BATCH":
            _inject_error(ridx, etype, "measured_at", f"{cycle_dates[0].isoformat()}T09:00:00Z")
        else:
            _inject_error(ridx, etype, "weight_kg", round(float(meas_df.at[ridx, "weight_kg"]), 0))

    meas_df = meas_df.drop(columns=["_cond"])

    tables = {
        "village": village_df,
        "ward": pd.DataFrame(ward_rows),
        "users": pd.DataFrame(users_rows),
        "facility": pd.DataFrame(facility_rows),
        "households": pd.DataFrame(hh_rows),
        "children": pd.DataFrame(child_rows),
        "centre_day": pd.DataFrame(centre_day_rows),
        "measurements": meas_df,
        "attendance": pd.DataFrame(att_rows),
        "thr": pd.DataFrame(thr_rows),
        "thr_stock": pd.DataFrame(thr_stock_rows),
        "illness": pd.DataFrame(ill_rows),
        "immunisation": pd.DataFrame(imm_rows),
        "visits": pd.DataFrame(visit_rows),
        "asha_notes": pd.DataFrame(note_rows),
        "referrals": pd.DataFrame(ref_rows),
        "training_progress": pd.DataFrame(training_rows),
    }
    return tables, pd.DataFrame(truth_rows), pd.DataFrame(error_rows)
