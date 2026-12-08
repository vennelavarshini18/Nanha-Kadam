import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { familyCode, thrId } from "../src/lib/thrIds.js";
import { localSample, stockView, UNVERIFIED, FAMILY } from "../src/lib/thrLifecycle.js";

test("all six offline bundles contain aligned household codes, batches and distinct household samples", () => {
  for (const name of ["supervisor_sector", "ward_1", "ward_2", "ward_3", "ward_4", "ward_5"]) {
    const { tables } = JSON.parse(readFileSync(new URL(`../public/seeds/${name}.json`, import.meta.url), "utf8"));
    assert.ok(tables.households.every((row) => row.family_ration_code === familyCode(row.household_id)));
    for (const ward of tables.ward) {
      const records = tables.thr_stock_ledger.filter((row) => row.ward_id === ward.ward_id);
      const view = stockView(records, tables.thr, "2026-12-09");
      assert.ok(view.available_packets > 0 && view.verified_family_packets > 0 && view.unverified_packets > 0);
      assert.equal(view.remaining_balance, view.received_packets - view.distributed_packets);
      const selected = tables.thr_callbacks.filter((row) => row.ward_id === ward.ward_id);
      assert.ok(selected.length >= 3 && new Set(selected.map((row) => row.household_id)).size === selected.length);
      for (const row of selected) assert.equal(row.id, thrId("callback", row.ward_id, row.cycle_month, row.household_id));
    }
  }
});

test("stock preview subtracts both pickups, separates verification modes, and excludes expired packets", () => {
  const base = { ward_id: "ward_1", batch_code: "TEST", product_type: "KHICHDI", cycle_month: "2026-12",
    expiry_date: "2026-12-31" };
  const ledger = [{ ...base, id: "receipt", entry_type: "DISPATCH_RECEIVED", packets_delta: 42 },
    { ...base, id: "a", entry_type: "DISTRIBUTED", packets_delta: -1 },
    { ...base, id: "b", entry_type: "DISTRIBUTED", packets_delta: -1 }];
  const rations = [{ collected: true, stock_ledger_id: "a", verification_mode: FAMILY },
    { collected: true, stock_ledger_id: "b", verification_mode: UNVERIFIED }];
  const view = stockView(ledger, rations, "2026-12-08");
  assert.equal(view.available_packets, 40);
  assert.equal(view.verified_family_packets, 1);
  assert.equal(view.unverified_packets, 1);
  assert.equal(stockView(ledger, rations, "2027-01-08").available_packets, 0);
});

test("offline selection prioritizes unverified pickups and samples distinct households", () => {
  const children = Array.from({ length: 17 }, (_, index) => ({
    child_id: `child_${index}`, household_id: index < 2 ? "same" : `family_${index}`, dob: "2025-02-10",
  }));
  children[15].is_practice = true;
  children[16].status = "MIGRATED_OUT";
  const input = { wardId: "ward_3", month: "2026-12", day: "2026-12-08", children, risks: [], existing: [],
    rations: [{ child_id: "child_1", period: "2026-12", collected: true, verification_mode: UNVERIFIED }] };
  const output = localSample(input);
  assert.equal(output.length, 3);
  assert.equal(output[0].child_id, "child_1");
  assert.equal(output[0].selection_reason, "UNVERIFIED_PICKUP");
  assert.equal(new Set(output.map((row) => row.household_id)).size, 3);
  assert.deepEqual(output, localSample(input));
});
