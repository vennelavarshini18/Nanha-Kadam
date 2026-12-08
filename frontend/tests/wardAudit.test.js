import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { auditRate, auditTone, auditTrend, buildWardAudit } from "../src/lib/wardAudit.js";

const asof = "2026-10-15";
const { tables } = JSON.parse(readFileSync(new URL("../public/seeds/supervisor_sector.json", import.meta.url), "utf8"));
const details = Object.fromEntries(tables.children.map((child) => [child.child_id, { child }]));
for (const [table, key] of Object.entries({ measurements: "measurements", visits: "visits", illness: "illness",
  thr: "thr", referrals: "referrals", immunisation: "immunisation" })) {
  for (const row of tables[table]) {
    const child = details[row.child_id];
    if (child) (child[key] ??= []).push(row);
  }
}
const extras = { wards: tables.ward, users: tables.users, facilities: tables.facility, details, asof,
  dqEvents: tables.dq_events, thrStock: tables.thr_stock, supplyReports: tables.supply_reports,
  followupEvents: tables.visit_followup_events,
  weightChecks: (tables.vhsnd_weight_checks || []).map((check) => ({ check, session: tables.vhsnd_session.find((row) => row.session_id === check.session_id) })),
};

test("the five seeded wards expose drill-down evidence and a weighted sector aggregate", () => {
  const { rows, village, modelWard } = buildWardAudit(extras);
  assert.equal(rows.length, 5);
  for (const key of ["urgent", "watch", "recovery", "postSam", "health", "coverage", "gps", "quality", "field", "closure"]) {
    assert.equal(village.cells[key].n, rows.reduce((sum, row) => sum + row.cells[key].n, 0));
    assert.equal(village.cells[key].items.length, rows.reduce((sum, row) => sum + row.cells[key].items.length, 0));
  }
  assert.ok(rows.every((row) => row.worker && !row.lastSync));
  assert.equal(modelWard, undefined);
  assert.ok(village.cells.coverage.n > 0 && village.cells.urgent.n > 0);
  assert.equal(village.cells.gps.denominator, 0);
  assert.equal(auditRate(village.cells.field), null);
  assert.equal(village.cells.closure.denominator, 0);
  assert.equal(village.cells.stockout.n, 1);
  assert.ok(village.prior.gps.denominator > 0);
  assert.equal(village.prior.gps.n, 0);
});

test("a Field Audit percentage requires an explicit check on a current measurement or a recorded visit", () => {
  const reading = tables.measurements.find((row) => row.date === asof);
  const recorded = buildWardAudit({ ...extras, acceptedMeasurements: [reading] }).village.cells.field;
  assert.equal(recorded.n, 1);
  assert.equal(recorded.denominator, 1);
  const rejected = buildWardAudit({ ...extras, rejectedMeasurements: [reading] }).village.cells.field;
  assert.equal(rejected.n, 0);
  assert.equal(rejected.denominator, 1);
});

test("zero burden stays sage even if a secondary alert exists and the coverage ramp is inverted", () => {
  for (const key of ["urgent", "watch", "health"]) {
    assert.equal(auditTone(key, { n: 0, denominator: 42, subs: [{ key: "nrc", count: 1 }] }), "optimal");
  }
  assert.deepEqual([0, 3, 10, 30].map((n) => auditTone("health", { n, denominator: 100 })),
    ["optimal", "low", "elevated", "priority"]);
  assert.deepEqual([95, 85, 70, 69].map((n) => auditTone("field", { n, denominator: 100 })),
    ["optimal", "low", "elevated", "priority"]);
});

test("age lenses partition the registered cohort and the centre lens excludes home-visit verification", () => {
  const full = buildWardAudit(extras).village;
  const home = buildWardAudit({ ...extras, ageGroup: "HOME" }).village;
  const centre = buildWardAudit({ ...extras, ageGroup: "CENTRE" }).village;
  assert.equal(home.cells.coverage.denominator + centre.cells.coverage.denominator, full.cells.coverage.denominator);
  assert.equal(centre.cells.gps.denominator, 0);
  assert.equal(auditTone("gps", centre.cells.gps), "empty");
  assert.equal(auditTrend({ n: 7, denominator: 10 }, { n: 4, denominator: 10 }), "up");
  assert.equal(auditTrend({ n: 1, denominator: 5 }, { n: 4, denominator: 10 }), "down");
  assert.equal(auditTrend({ n: 2, denominator: 5 }, { n: 4, denominator: 10 }), "flat");
  assert.equal(auditTrend({ n: 2, denominator: 5 }, { n: 0, denominator: 0 }), null);
});
