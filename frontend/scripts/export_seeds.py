#!/usr/bin/env python3
"""Export per-ward AWW and supervisor offline JSON seed bundles from village parquet files.

Normalizes P1's parquet column names into P2's canonical docs/SCHEMA.md format and
attaches deterministic [sync] metadata so Dexie, the UI, and /sync share one schema.
"""

from __future__ import annotations

import json
import os
import uuid
from datetime import date, datetime
from pathlib import Path
from typing import Any

import pyarrow.parquet as pq

PROJECT_ROOT = Path(__file__).resolve().parents[2]
VILLAGE_DIR = PROJECT_ROOT / "data" / "synth" / "village"
OUT_DIR = PROJECT_ROOT / "frontend" / "public" / "seeds"
SCHEMA_VERSION = os.environ.get("SCHEMA_VERSION", "0.1.0")
DEFAULT_UPDATED_AT = "2026-10-15T00:00:00Z"

SYNC_TABLES = {
    "children",
    "measurements",
    "measurement_audit",
    "attendance",
    "thr",
    "illness",
    "immunisation",
    "visits",
    "asha_notes",
    "actions",
    "referrals",
}


def _json_safe(val: Any) -> Any:
    if isinstance(val, (datetime, date)):
        return val.isoformat()
    if hasattr(val, "as_py"):
        return _json_safe(val.as_py())
    return val


def _read_parquet(name: str) -> list[dict[str, Any]]:
    path = VILLAGE_DIR / f"{name}.parquet"
    if not path.exists():
        return []
    table = pq.read_table(path)
    cols = table.column_names
    rows: list[dict[str, Any]] = []
    py_cols = {c: table[c].to_pylist() for c in cols}
    for i in range(table.num_rows):
        rows.append({c: _json_safe(py_cols[c][i]) for c in cols})
    return rows


def _ts_from_date(d: Any, time_part: str = "09:00:00Z") -> str:
    if not d:
        return DEFAULT_UPDATED_AT
    return f"{d}T{time_part}"


def _sync_meta(table: str, key: str, updated_at: str | None = None) -> dict[str, Any]:
    return {
        "client_uuid": str(uuid.uuid5(uuid.NAMESPACE_DNS, f"nanha-kadam:{table}:{key}")),
        "updated_at": updated_at or DEFAULT_UPDATED_AT,
        "version": 1,
        "deleted_at": None,
    }


def _normalize_row(table: str, row: dict[str, Any]) -> dict[str, Any]:
    r = dict(row)

    if table == "facility":
        r["type"] = r.pop("facility_type", r.get("type", "AWC"))
    elif table == "households":
        r["wealth_q"] = r.pop("wealth_quintile", r.get("wealth_q"))
        r["migrant_flag"] = bool(r.pop("migrant_season", r.get("migrant_flag", False)))
    elif table == "users":
        if r.get("role") == "SUPERVISOR":
            r["role"] = "MUKHYA_SEVIKA"
        r.setdefault("badge_on", bool(r.get("abhyas_completed", False)))
    elif table == "centre_day":
        r["closed_reason"] = r.pop("close_reason", r.get("closed_reason"))
    elif table == "measurements":
        measured_at = str(r.get("measured_at") or DEFAULT_UPDATED_AT)
        r["date"] = r.get("date") or measured_at[:10]
        r.setdefault("session_id", None)
        r.setdefault("entry_mode", "LIVE")
        r.setdefault("muac_band", None)
        r.update(_sync_meta(table, r["meas_id"], measured_at))
    elif table == "attendance":
        r["hcm_taken"] = r.pop("hcm_served", r.get("hcm_taken", False))
        r.setdefault("lethargic", False)
        r.update(_sync_meta(table, f"{r['child_id']}:{r['date']}", _ts_from_date(r.get("date"), "09:00:00Z")))
    elif table == "thr":
        dist_date = r.get("distribution_date") or "2026-10-01"
        distributed = bool(r.get("distributed", False))
        r["period"] = r.get("period") or str(dist_date)[:7]
        r.setdefault("entitled", True)
        r["collected"] = distributed
        r["collected_on"] = dist_date if distributed else None
        r.update(_sync_meta(table, r["thr_id"], _ts_from_date(dist_date, "10:00:00Z")))
    elif table == "thr_stock":
        d = str(r.get("date") or "2026-10-01")
        r["month"] = r.get("month") or d[:7]
        r["received"] = r.pop("received_packets", r.get("received", 0))
        r["issued"] = r.pop("distributed_packets", r.get("issued", 0))
        r.setdefault("stockout_days", 1 if r.get("stockout_flag") else 0)
    elif table == "illness":
        r["ill_id"] = r.pop("illness_id", r.get("ill_id"))
        r["start"] = r.pop("onset_date", r.get("start"))
        r.setdefault("end", None)
        r["type"] = r.pop("illness_type", r.get("type"))
        r.update(_sync_meta(table, r["ill_id"], _ts_from_date(r.get("start"), "08:00:00Z")))
    elif table == "immunisation":
        r["vaccine"] = r.pop("dose_code", r.get("vaccine"))
        r["due"] = r.pop("due_date", r.get("due"))
        r["given"] = r.pop("given_date", r.get("given"))
        r.setdefault("source", "CARD" if r.get("given") else "UNKNOWN")
        r.setdefault("recorded_by", None)
        ts = _ts_from_date(r.get("given") or r.get("due"), "09:00:00Z")
        r.update(_sync_meta(table, f"{r['child_id']}:{r['vaccine']}", ts))
    elif table == "visits":
        visit_date = r.get("visit_date") or "2026-10-01"
        r["planned"] = r.get("planned") or visit_date
        r.setdefault("actual", visit_date)
        r["type"] = r.pop("visit_type", r.get("type", "HOME_VISIT"))
        r.setdefault("gps_status", "UNVERIFIED")
        r.setdefault("dist_bucket", None)
        r.setdefault("accuracy_m", None)
        r.update(_sync_meta(table, r["visit_id"], _ts_from_date(visit_date, "12:00:00Z")))
    elif table == "asha_notes":
        created = str(r.get("created_at") or DEFAULT_UPDATED_AT)
        r["date"] = r.get("date") or created[:10]
        r["author"] = r.pop("author_user_id", r.get("author"))
        r["text_hi"] = r.pop("note_text_hi", r.get("text_hi", ""))
        r.update(_sync_meta(table, r["note_id"], created))
    elif table == "referrals":
        r["ref_id"] = r.pop("referral_id", r.get("ref_id"))
        r["created"] = r.pop("referred_at", r.get("created"))
        r["criteria"] = r.pop("reason_code", r.get("criteria"))
        if r.get("status") == "OPEN":
            r["status"] = "GENERATED"
        r.update(_sync_meta(table, r["ref_id"], r["created"]))
    elif table == "children":
        r.update(_sync_meta(table, r["child_id"], r.get("enrolled_at")))
    elif table == "training_progress":
        r["module"] = r.pop("module_code", r.get("module"))
        r.setdefault("attempt", 1)
        r["score"] = r.pop("score_pct", r.get("score", 0.0))
        r["completed_on"] = r.pop("completed_at", r.get("completed_on"))

    return r


def _load_all_tables() -> dict[str, list[dict[str, Any]]]:
    table_names = [
        "village",
        "ward",
        "users",
        "facility",
        "households",
        "children",
        "centre_day",
        "measurements",
        "attendance",
        "thr",
        "thr_stock",
        "illness",
        "immunisation",
        "visits",
        "asha_notes",
        "referrals",
        "training_progress",
    ]
    return {name: [_normalize_row(name, row) for row in _read_parquet(name)] for name in table_names}


def _build_ward_bundle(all_tables: dict[str, list[dict[str, Any]]], ward_id: str) -> dict[str, Any]:
    ward_scoped = {
        "ward",
        "households",
        "children",
        "centre_day",
        "measurements",
        "attendance",
        "thr",
        "thr_stock",
        "illness",
        "immunisation",
        "visits",
        "asha_notes",
        "referrals",
        "training_progress",
    }
    tables: dict[str, list[dict[str, Any]]] = {}
    for name, rows in all_tables.items():
        if name == "village":
            tables[name] = rows
        elif name == "users":
            tables[name] = [r for r in rows if r.get("ward_id") == ward_id]
        elif name == "facility":
            tables[name] = [r for r in rows if r.get("ward_id") in (ward_id, None, "")]
        elif name in ward_scoped:
            tables[name] = [r for r in rows if r.get("ward_id") == ward_id]
        else:
            tables[name] = rows

    # Ensure derived/optional tables exist as empty arrays until populated
    for extra in (
        "measurement_audit",
        "alerts",
        "actions",
        "risk",
        "risk_reasons",
        "vhsnd_session",
        "supply_reports",
        "counselling_plays",
        "visit_plan",
    ):
        tables.setdefault(extra, [])

    return {
        "schema_version": SCHEMA_VERSION,
        "scope": "AWW",
        "ward_id": ward_id,
        "generated_at": DEFAULT_UPDATED_AT,
        "tables": tables,
    }


def _build_supervisor_bundle(all_tables: dict[str, list[dict[str, Any]]]) -> dict[str, Any]:
    tables = dict(all_tables)
    for extra in (
        "measurement_audit",
        "alerts",
        "actions",
        "risk",
        "risk_reasons",
        "vhsnd_session",
        "supply_reports",
        "counselling_plays",
        "visit_plan",
    ):
        tables.setdefault(extra, [])

    return {
        "schema_version": SCHEMA_VERSION,
        "scope": "MUKHYA_SEVIKA",
        "ward_id": None,
        "generated_at": DEFAULT_UPDATED_AT,
        "tables": tables,
    }


def main() -> None:
    from thr_demo import add_thr_demo
    if not VILLAGE_DIR.exists():
        raise SystemExit(f"Missing village parquet directory: {VILLAGE_DIR}")

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    all_tables = _load_all_tables()
    wards = sorted(all_tables["ward"], key=lambda w: w.get("ward_no", 0))

    for ward in wards:
        ward_id = ward["ward_id"]
        bundle = _build_ward_bundle(all_tables, ward_id)
        add_thr_demo(bundle["tables"])
        out_path = OUT_DIR / f"{ward_id}.json"
        out_path.write_text(json.dumps(bundle, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
        print(f"Wrote {out_path.relative_to(PROJECT_ROOT)} ({len(bundle['tables']['children'])} children)")

    sup_bundle = _build_supervisor_bundle(all_tables)
    add_thr_demo(sup_bundle["tables"])
    sup_path = OUT_DIR / "supervisor_sector.json"
    sup_path.write_text(json.dumps(sup_bundle, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"Wrote {sup_path.relative_to(PROJECT_ROOT)} ({len(sup_bundle['tables']['children'])} children)")


if __name__ == "__main__":
    main()
