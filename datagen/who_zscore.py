"""Exact WHO Child Growth Standards LMS z-score and weight-velocity calculations."""

from __future__ import annotations

from functools import lru_cache
from pathlib import Path
from typing import Literal

import numpy as np
import pandas as pd

PROJECT_ROOT = Path(__file__).resolve().parent.parent
WHO_DIR = PROJECT_ROOT / "data" / "reference" / "who"

Sex = Literal["M", "F"]
MeasType = Literal["LENGTH", "HEIGHT"]

MONTH_DAYS = 30.4375
LENGTH_TO_HEIGHT_AGE_DAYS = 731  # < 24 months recumbent length; >= 24 months standing height
LENGTH_HEIGHT_OFFSET_CM = 0.7


@lru_cache(maxsize=None)
def _load_table(name: str) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    path = WHO_DIR / f"{name}.csv"
    df = pd.read_csv(path)
    return (
        df["index_val"].to_numpy(dtype=np.float64),
        df["L"].to_numpy(dtype=np.float64),
        df["M"].to_numpy(dtype=np.float64),
        df["S"].to_numpy(dtype=np.float64),
    )


@lru_cache(maxsize=None)
def _load_velocity_table(name: str) -> pd.DataFrame:
    return pd.read_csv(WHO_DIR / f"{name}.csv")


def _sex_suffix(sex: str) -> str:
    s = str(sex).strip().upper()
    if s in ("M", "BOY", "BOYS", "MALE"):
        return "boys"
    if s in ("F", "GIRL", "GIRLS", "FEMALE"):
        return "girls"
    raise ValueError(f"Invalid sex code: {sex!r}")


def lms_zscore(
    x: float | np.ndarray,
    L: float | np.ndarray,
    M: float | np.ndarray,
    S: float | np.ndarray,
) -> float | np.ndarray:
    """Compute WHO LMS z-score with restricted tail adjustment for |Z| > 3."""
    scalar = np.ndim(x) == 0 and np.ndim(L) == 0 and np.ndim(M) == 0 and np.ndim(S) == 0
    x_arr = np.asarray(x, dtype=np.float64)
    L_arr = np.asarray(L, dtype=np.float64)
    M_arr = np.asarray(M, dtype=np.float64)
    S_arr = np.asarray(S, dtype=np.float64)

    ratio = x_arr / M_arr
    small_l = np.abs(L_arr) < 1e-12
    safe_l = np.where(small_l, 1.0, L_arr)
    z = np.where(
        small_l,
        np.log(ratio) / S_arr,
        (np.power(ratio, safe_l) - 1.0) / (safe_l * S_arr),
    )

    # WHO 2006 restricted tail adjustment for |Z| > 3
    high = z > 3.0
    if np.any(high):
        sd3pos = np.where(
            small_l,
            M_arr * np.exp(3.0 * S_arr),
            M_arr * np.power(1.0 + safe_l * S_arr * 3.0, 1.0 / safe_l),
        )
        sd2pos = np.where(
            small_l,
            M_arr * np.exp(2.0 * S_arr),
            M_arr * np.power(1.0 + safe_l * S_arr * 2.0, 1.0 / safe_l),
        )
        sd23pos = sd3pos - sd2pos
        z = np.where(high, 3.0 + (x_arr - sd3pos) / sd23pos, z)

    low = z < -3.0
    if np.any(low):
        sd3neg = np.where(
            small_l,
            M_arr * np.exp(-3.0 * S_arr),
            M_arr * np.power(1.0 + safe_l * S_arr * (-3.0), 1.0 / safe_l),
        )
        sd2neg = np.where(
            small_l,
            M_arr * np.exp(-2.0 * S_arr),
            M_arr * np.power(1.0 + safe_l * S_arr * (-2.0), 1.0 / safe_l),
        )
        sd23neg = sd2neg - sd3neg
        z = np.where(low, -3.0 + (x_arr - sd3neg) / sd23neg, z)

    return float(z) if scalar else z


def inverse_lms(
    z: float | np.ndarray,
    L: float | np.ndarray,
    M: float | np.ndarray,
    S: float | np.ndarray,
) -> float | np.ndarray:
    """Invert WHO LMS z-score (with |Z| > 3 tail adjustment) back to measurement value."""
    scalar = np.ndim(z) == 0 and np.ndim(L) == 0 and np.ndim(M) == 0 and np.ndim(S) == 0
    z_arr = np.asarray(z, dtype=np.float64)
    L_arr = np.asarray(L, dtype=np.float64)
    M_arr = np.asarray(M, dtype=np.float64)
    S_arr = np.asarray(S, dtype=np.float64)

    small_l = np.abs(L_arr) < 1e-12
    safe_l = np.where(small_l, 1.0, L_arr)

    x = np.where(
        small_l,
        M_arr * np.exp(S_arr * z_arr),
        M_arr * np.power(np.maximum(1e-6, 1.0 + safe_l * S_arr * z_arr), 1.0 / safe_l),
    )

    high = z_arr > 3.0
    if np.any(high):
        sd3pos = M_arr * np.power(1.0 + safe_l * S_arr * 3.0, 1.0 / safe_l)
        sd2pos = M_arr * np.power(1.0 + safe_l * S_arr * 2.0, 1.0 / safe_l)
        x = np.where(high, sd3pos + (z_arr - 3.0) * (sd3pos - sd2pos), x)

    low = z_arr < -3.0
    if np.any(low):
        sd3neg = M_arr * np.power(1.0 + safe_l * S_arr * (-3.0), 1.0 / safe_l)
        sd2neg = M_arr * np.power(1.0 + safe_l * S_arr * (-2.0), 1.0 / safe_l)
        x = np.where(low, sd3neg + (z_arr - (-3.0)) * (sd2neg - sd3neg), x)

    return float(x) if scalar else x


def normalize_len_ht(len_ht_cm: float, age_days: int, meas_type: str | None = None) -> tuple[float, str]:
    """Enforce <24m=LENGTH, >=24m=HEIGHT with official 0.7 cm conversion if swapped."""
    expected = "LENGTH" if age_days < LENGTH_TO_HEIGHT_AGE_DAYS else "HEIGHT"
    if meas_type is None:
        return float(len_ht_cm), expected
    mt = str(meas_type).strip().upper()
    if mt not in ("LENGTH", "HEIGHT"):
        raise ValueError(f"Invalid meas_type: {meas_type!r}")
    if expected == "LENGTH" and mt == "HEIGHT":
        return float(len_ht_cm) + LENGTH_HEIGHT_OFFSET_CM, "LENGTH"
    if expected == "HEIGHT" and mt == "LENGTH":
        return float(len_ht_cm) - LENGTH_HEIGHT_OFFSET_CM, "HEIGHT"
    return float(len_ht_cm), expected


def _interp_lms(table_name: str, index_val: float) -> tuple[float, float, float]:
    idx, L, M, S = _load_table(table_name)
    return (
        float(np.interp(index_val, idx, L)),
        float(np.interp(index_val, idx, M)),
        float(np.interp(index_val, idx, S)),
    )


def z_wfh(
    weight_kg: float,
    len_ht_cm: float,
    sex: str,
    age_days: int,
    meas_type: str | None = None,
) -> float:
    """Weight-for-length (<24m) or weight-for-height (>=24m) z-score."""
    adj_cm, canonical_type = normalize_len_ht(len_ht_cm, age_days, meas_type)
    prefix = "wfl" if canonical_type == "LENGTH" else "wfh"
    L, M, S = _interp_lms(f"{prefix}_{_sex_suffix(sex)}", adj_cm)
    return float(lms_zscore(weight_kg, L, M, S))


def z_wfa(weight_kg: float, sex: str, age_days: int) -> float:
    """Weight-for-age z-score."""
    L, M, S = _interp_lms(f"wfa_{_sex_suffix(sex)}", float(age_days))
    return float(lms_zscore(weight_kg, L, M, S))


def z_hfa(
    len_ht_cm: float,
    sex: str,
    age_days: int,
    meas_type: str | None = None,
) -> float:
    """Length/height-for-age z-score."""
    adj_cm, _ = normalize_len_ht(len_ht_cm, age_days, meas_type)
    L, M, S = _interp_lms(f"lhfa_{_sex_suffix(sex)}", float(age_days))
    return float(lms_zscore(adj_cm, L, M, S))


def z_muac(muac_cm: float, sex: str, age_days: int) -> float:
    """MUAC-for-age z-score (defined for >= 91 days; NaN if < 91 days)."""
    if age_days < 91 or np.isnan(muac_cm):
        return float("nan")
    L, M, S = _interp_lms(f"muac_{_sex_suffix(sex)}", float(age_days))
    return float(lms_zscore(muac_cm, L, M, S))


def lms_median_weight_for_age(sex: str, age_days: int) -> tuple[float, float, float]:
    return _interp_lms(f"wfa_{_sex_suffix(sex)}", float(age_days))


def lms_median_height_for_age(sex: str, age_days: int) -> tuple[float, float, float]:
    return _interp_lms(f"lhfa_{_sex_suffix(sex)}", float(age_days))


def lms_weight_for_len_ht(len_ht_cm: float, sex: str, age_days: int) -> tuple[float, float, float]:
    canonical_type = "LENGTH" if age_days < LENGTH_TO_HEIGHT_AGE_DAYS else "HEIGHT"
    prefix = "wfl" if canonical_type == "LENGTH" else "wfh"
    return _interp_lms(f"{prefix}_{_sex_suffix(sex)}", float(len_ht_cm))


def wvel_2m_threshold_kg(sex: str, age_months: float) -> float:
    """Official WHO 2-month weight velocity Flatline Alert threshold (kg) for <24 months."""
    if age_months >= 24:
        return float("nan")
    df = _load_velocity_table(f"wvel_2m_{_sex_suffix(sex)}")
    end_mo = int(np.clip(round(age_months), 2, 24))
    row = df.loc[df["end_month"] == end_mo].iloc[0]
    return max(0.0, float(row["SD2neg"]) / 1000.0)


def is_flatline_2m(wt_gain_2m_kg: float | None, sex: str, age_months: float) -> bool:
    """True when a <24m child's 2-month weight gain falls below WHO velocity threshold."""
    if wt_gain_2m_kg is None or np.isnan(wt_gain_2m_kg) or age_months >= 24:
        return False
    thresh = wvel_2m_threshold_kg(sex, age_months)
    return bool(wt_gain_2m_kg <= thresh)


def classify_l1(z_wfh_val: float, muac_cm: float | None, oedema: bool, age_months: float) -> str:
    """Deterministic L1 WHO classification: NORMAL, MAM, or SAM."""
    has_muac = age_months >= 6 and muac_cm is not None and not np.isnan(muac_cm)
    if oedema or z_wfh_val < -3.0 or (has_muac and muac_cm < 11.5):
        return "SAM"
    if z_wfh_val < -2.0 or (has_muac and muac_cm < 12.5):
        return "MAM"
    return "NORMAL"
