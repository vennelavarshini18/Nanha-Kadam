"""Attach one synthetic THR ledger and callback sample per ward to PWA demo bundles."""

from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "backend"))
from app.db.thr_ids import family_code, thr_id

CYCLE = "2026-12"
EXPIRY = "2027-03-31"


def add_thr_demo(tables):
    households = tables["households"]
    for row in households:
        row["family_ration_code"] = family_code(row["household_id"])
    existing = [row for row in tables["thr"] if row.get("period") != CYCLE or not row.get("stock_ledger_id")]
    ledger, callbacks = [], []
    for ward in tables["ward"]:
        key = ward["ward_id"]
        children = sorted(
            (row for row in tables["children"] if row["ward_id"] == key and not row.get("is_practice")
             and not row.get("is_scripted") and row.get("status") != "MIGRATED_OUT"),
            key=lambda row: row["child_id"],
        )
        number = ward["ward_no"]
        balance = 42 + number
        batch = f"UP-SHG-2026-12-{number}"
        product = "BAL_PUSHTIK_KHICHDI" if number % 2 else "BAL_PUSHTIK_BARFI"
        worker = ward.get("aww_user_id") or f"usr_aww_{number}"
        common = dict(ward_id=key, cycle_month=CYCLE, batch_code=batch, product_type=product,
                      expiry_date=EXPIRY, recorded_by=worker, version=1, deleted_at=None)
        identifier = thr_id("demo-receipt", key, CYCLE)
        arrival = f"{CYCLE}-01T05:00:00Z"
        ledger.append(dict(**common, id=identifier, client_uuid=identifier, recorded_at=arrival, updated_at=arrival,
                           child_id=None, entry_type="DISPATCH_RECEIVED", packets_delta=balance, balance_after=balance))
        ration = {}
        for index, child in enumerate(children[:9 + number]):
            cid = child["child_id"]
            day = f"{CYCLE}-02"
            stamp = f"{day}T08:{index:02d}:00Z"
            identifier = thr_id("distribution", cid, CYCLE)
            balance -= 1
            ledger.append(dict(**common, id=identifier, client_uuid=identifier, recorded_at=stamp, updated_at=stamp,
                               child_id=cid, entry_type="DISTRIBUTED", packets_delta=-1, balance_after=balance))
            mode = "FAMILY_CODE_VERIFIED" if index % 3 else "UNVERIFIED_AWW_ONLY"
            event = thr_id("pickup", cid, CYCLE)
            record = dict(thr_id=event, child_id=cid, ward_id=key, period=CYCLE, entitled=True, collected=True,
                          collected_on=day, pickup_recorded_at=stamp, packets_given=1, miss_reason=None,
                          verification_mode=mode, stock_ledger_id=identifier, needs_review=False)
            ration[cid] = record
            existing.append(record)
        by_household = {}
        for child in children:
            hid, cid = child["household_id"], child["child_id"]
            unverified = ration.get(cid, {}).get("verification_mode") == "UNVERIFIED_AWW_ONLY"
            candidate = (0 if unverified else 1, cid)
            if hid not in by_household or candidate < by_household[hid]:
                by_household[hid] = candidate
        ranked = sorted(by_household, key=lambda hid: (by_household[hid][0], thr_id("sample", key, CYCLE, hid)))
        for hid in ranked[:max(3, (len(ranked) + 4) // 5)]:
            priority, cid = by_household[hid]
            identifier = thr_id("callback", key, CYCLE, hid)
            callbacks.append(dict(
                id=identifier, client_uuid=identifier, updated_at=f"{CYCLE}-03T05:00:00Z", version=1, deleted_at=None,
                ward_id=key, household_id=hid, child_id=cid, thr_event_id=ration.get(cid, {}).get("thr_id"),
                cycle_month=CYCLE, selection_reason="UNVERIFIED_PICKUP" if priority == 0 else "RANDOM_20_PCT",
                status="PENDING_CALL", callback_channel="SUPERVISOR_CALL",
            ))
    tables.update(thr=existing, thr_stock_ledger=ledger, thr_callbacks=callbacks)


if __name__ == "__main__":
    import json
    for path in sorted((Path(__file__).resolve().parents[1] / "public" / "seeds").glob("*.json")):
        bundle = json.loads(path.read_text(encoding="utf-8"))
        add_thr_demo(bundle["tables"])
        path.write_text(json.dumps(bundle, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
