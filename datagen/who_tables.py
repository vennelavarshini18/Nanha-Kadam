"""Convert raw WHO Child Growth Standards .xlsx files into standardized CSVs."""

from __future__ import annotations

import re
from pathlib import Path

import pandas as pd

PROJECT_ROOT = Path(__file__).resolve().parent.parent
WHO_DIR = PROJECT_ROOT / "data" / "reference" / "who"

ANTHRO_SPECS: list[tuple[str, str, str]] = [
    ("wfl-boys-zscore-expanded-table.xlsx", "wfl_boys.csv", "M"),
    ("wfl-girls-zscore-expanded-table.xlsx", "wfl_girls.csv", "F"),
    ("wfh-boys-zscore-expanded-tables.xlsx", "wfh_boys.csv", "M"),
    ("wfh-girls-zscore-expanded-tables.xlsx", "wfh_girls.csv", "F"),
    ("wfa-boys-zscore-expanded-tables.xlsx", "wfa_boys.csv", "M"),
    ("wfa-girls-zscore-expanded-tables.xlsx", "wfa_girls.csv", "F"),
    ("lhfa-boys-zscore-expanded-tables.xlsx", "lhfa_boys.csv", "M"),
    ("lhfa-girls-zscore-expanded-tables.xlsx", "lhfa_girls.csv", "F"),
    ("acfa-boys-zscore-expanded-tables.xlsx", "muac_boys.csv", "M"),
    ("acfa-girls-zscore-expanded-tables.xlsx", "muac_girls.csv", "F"),
]

VELOCITY_SPECS: list[tuple[str, str, str]] = [
    ("ttt-weight-boys-1mon-z.xlsx", "wvel_1m_boys.csv", "M"),
    ("ttt-weight-girls-1mon-z.xlsx", "wvel_1m_girls.csv", "F"),
    ("ttt-weight-boys-2mon-z.xlsx", "wvel_2m_boys.csv", "M"),
    ("ttt-weight-girls-2mon-z.xlsx", "wvel_2m_girls.csv", "F"),
]


def _parse_interval_months(interval: str) -> tuple[int, int]:
    """Parse WHO velocity interval labels like '0 – 4 wks', '4 wks – 2 mo', '10-12 mo'."""
    text = str(interval).strip().lower()
    if "4 wks" in text and text.startswith("0"):
        return 0, 1
    if "4 wks" in text and "2 mo" in text:
        return 1, 2
    nums = [int(n) for n in re.findall(r"\d+", text)]
    if len(nums) >= 2:
        return nums[0], nums[1]
    raise ValueError(f"Unrecognized WHO velocity interval: {interval!r}")


def convert_anthro_table(xlsx_path: Path, csv_path: Path, sex: str) -> Path:
    df = pd.read_excel(xlsx_path)
    index_col = df.columns[0]
    out = pd.DataFrame(
        {
            "sex": sex,
            "index_val": pd.to_numeric(df[index_col], errors="raise"),
            "L": pd.to_numeric(df["L"], errors="raise"),
            "M": pd.to_numeric(df["M"], errors="raise"),
            "S": pd.to_numeric(df["S"], errors="raise"),
            "SD3neg": pd.to_numeric(df["SD3neg"], errors="raise"),
            "SD2neg": pd.to_numeric(df["SD2neg"], errors="raise"),
            "SD2": pd.to_numeric(df["SD2"], errors="raise"),
            "SD3": pd.to_numeric(df["SD3"], errors="raise"),
        }
    )
    out = out.sort_values("index_val").reset_index(drop=True)
    out.to_csv(csv_path, index=False)
    return csv_path


def convert_velocity_table(xlsx_path: Path, csv_path: Path, sex: str) -> Path:
    df = pd.read_excel(xlsx_path)
    intervals = [_parse_interval_months(val) for val in df["Interval"]]
    out = pd.DataFrame(
        {
            "sex": sex,
            "interval": df["Interval"].astype(str).str.strip(),
            "start_month": [s for s, _ in intervals],
            "end_month": [e for _, e in intervals],
            "L": pd.to_numeric(df["L"], errors="raise"),
            "M": pd.to_numeric(df["M"], errors="raise"),
            "S": pd.to_numeric(df["S"], errors="raise"),
            "delta": pd.to_numeric(df["Delta"], errors="raise"),
            "SD3neg": pd.to_numeric(df["-3 SD"], errors="raise"),
            "SD2neg": pd.to_numeric(df["-2 SD"], errors="raise"),
            "SD1neg": pd.to_numeric(df["-1 SD"], errors="raise"),
            "SD0": pd.to_numeric(df["Median"], errors="raise"),
            "SD1": pd.to_numeric(df["1 SD"], errors="raise"),
            "SD2": pd.to_numeric(df["2 SD"], errors="raise"),
            "SD3": pd.to_numeric(df["3 SD"], errors="raise"),
        }
    )
    out = out.sort_values(["start_month", "end_month"]).reset_index(drop=True)
    out.to_csv(csv_path, index=False)
    return csv_path


def convert_all_who_tables(who_dir: Path = WHO_DIR) -> list[Path]:
    written: list[Path] = []
    for src_name, dst_name, sex in ANTHRO_SPECS:
        src = who_dir / src_name
        if not src.exists():
            raise FileNotFoundError(f"Missing raw WHO reference file: {src}")
        written.append(convert_anthro_table(src, who_dir / dst_name, sex))
    for src_name, dst_name, sex in VELOCITY_SPECS:
        src = who_dir / src_name
        if not src.exists():
            raise FileNotFoundError(f"Missing raw WHO velocity file: {src}")
        written.append(convert_velocity_table(src, who_dir / dst_name, sex))
    return written


if __name__ == "__main__":
    paths = convert_all_who_tables()
    print(f"Converted {len(paths)} WHO reference CSV files in {WHO_DIR}")
