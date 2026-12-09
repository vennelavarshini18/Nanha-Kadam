import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  getAllFeatureFlags,
  isFeatureEnabled,
  PART3_FEATURE_DEFAULTS,
  resetFeatureFlags,
  setFeatureFlags,
} from "../src/lib/features.js";
import { classifyGpsDistance } from "../src/lib/geoHelper.js";
import { getThreshold, THRESHOLDS } from "../src/lib/thresholds.js";
import { evaluateChildSchedule, vaccineStatus } from "../src/lib/vaccines.js";

test("features expose config/features.json + Part 3 defaults and safe overrides", () => {
  resetFeatureFlags();
  assert.equal(isFeatureEnabled("vaccines"), true);
  assert.equal(isFeatureEnabled("vhsnd"), true);
  assert.equal(isFeatureEnabled("whatif"), false);
  assert.equal(isFeatureEnabled("foods"), false);
  assert.equal(isFeatureEnabled("route"), false);
  assert.equal(isFeatureEnabled("muac_band"), false);
  assert.equal(PART3_FEATURE_DEFAULTS.poochhiye, false);
  assert.equal(isFeatureEnabled("poochhiye"), true, "the shipped config opens Poochhiye on a fresh browser");

  setFeatureFlags({ poochhiye: false });
  assert.equal(isFeatureEnabled("poochhiye"), false);
  setFeatureFlags({ poochhiye: true, unknown_flag: true });
  assert.equal(isFeatureEnabled("poochhiye"), true);
  assert.equal(isFeatureEnabled("unknown_flag"), false);
  assert.equal("unknown_flag" in getAllFeatureFlags(), false);
  resetFeatureFlags();
  assert.equal(isFeatureEnabled("poochhiye"), true);
});

test("thresholds expose Part 2 and Part 3 constants consistently", () => {
  assert.equal(THRESHOLDS.cluster.rate_min, 0.15);
  assert.equal(THRESHOLDS.cluster.ewma_lambda, 0.3);
  assert.equal(getThreshold("kalman", "obs_var"), 0.04);
  assert.equal(getThreshold("poochhiye", "similarity_gate"), 0.42);
  assert.equal(getThreshold("gps", "same_household_window_min"), 30);
  assert.equal(getThreshold("vaccine", "grace_days"), 14);
});

test("exported offline seed bundles match Part 1/2 schema normalizations", () => {
  const sector = JSON.parse(
    readFileSync(new URL("../public/seeds/supervisor_sector.json", import.meta.url), "utf8"),
  );
  const t = sector.tables;
  assert.ok(t.children.length >= 200);

  assert.ok("wealth_q" in t.households[0]);
  assert.ok("migrant_flag" in t.households[0]);
  assert.equal("wealth_quintile" in t.households[0], false);

  assert.equal(t.users.some((u) => u.role === "SUPERVISOR"), false);
  assert.ok(t.users.some((u) => u.role === "MUKHYA_SEVIKA"));

  assert.equal(t.referrals.some((r) => r.status === "OPEN"), false);

  assert.ok("entry_mode" in t.measurements[0]);
  assert.ok("source" in t.immunisation[0]);
  assert.equal("lat" in t.visits[0], false);
  assert.equal("lng" in t.visits[0], false);
  assert.ok(Array.isArray(t.vhsnd_session));
  assert.ok(Array.isArray(t.supply_reports));
  assert.ok(Array.isArray(t.counselling_plays));
  assert.ok(Array.isArray(t.visit_plan));
});

test("classifyGpsDistance enforces radius/accuracy without raw coordinates", () => {
  assert.deepEqual(classifyGpsDistance(120, 40), { gps_status: "VERIFIED", dist_bucket: "<=150m" });
  assert.deepEqual(classifyGpsDistance(300, 40), { gps_status: "NEAR", dist_bucket: "<=450m" });
  assert.deepEqual(classifyGpsDistance(600, 40), { gps_status: "UNVERIFIED", dist_bucket: ">450m" });
  assert.deepEqual(classifyGpsDistance(50, 200), { gps_status: "UNVERIFIED", dist_bucket: "UNVERIFIED" });
});

test("vaccineStatus classifies UPCOMING, DUE, OVERDUE, UNKNOWN, and GIVEN around grace window", () => {
  const dose = { dose_code: "PENTA-1", due_days: 42, window_start_days: 42, window_end_days: 69 };
  const dob = "2026-01-01";
  assert.equal(vaccineStatus({ dob, dose, asof: "2026-02-01" }), "UPCOMING");
  assert.equal(vaccineStatus({ dob, dose, asof: "2026-03-10" }), "DUE");
  assert.equal(vaccineStatus({ dob, dose, asof: "2026-03-25" }), "DUE"); // day 83 == end(69)+grace(14)
  assert.equal(vaccineStatus({ dob, dose, asof: "2026-03-26" }), "OVERDUE");
  assert.equal(vaccineStatus({ dob, dose, source: "UNKNOWN", asof: "2026-03-26" }), "UNKNOWN");
  assert.equal(vaccineStatus({ dob, dose, givenOn: "2026-02-15", asof: "2026-03-26" }), "GIVEN");
  assert.equal(vaccineStatus({ dob, dose, givenOn: "2026-03-30", asof: "2026-03-26" }), "OVERDUE");
});

test("evaluateChildSchedule matches underscore and alias seed vaccine codes against UIP schedule", () => {
  const sched = evaluateChildSchedule({
    dob: "2025-01-01",
    asof: "2026-10-15",
    records: [
      { vaccine: "OPV_0", status: "GIVEN", due: "2025-01-01", given: "2025-01-02" },
      { vaccine: "PENTA_1", status: "GIVEN", due: "2025-02-12", given: "2025-02-15" },
      { vaccine: "DPT_B1", status: "GIVEN", due: "2026-04-26", given: "2026-05-01" },
    ],
  });
  const byCode = Object.fromEntries(sched.map((d) => [d.dose_code, d]));
  assert.equal(byCode["OPV-0"].status, "GIVEN");
  assert.equal(byCode["PENTA-1"].status, "GIVEN");
  assert.equal(byCode["DPT-BOOSTER-1"].status, "GIVEN");
  assert.equal("OPV_0" in byCode, false);
  assert.equal("DPT_B1" in byCode, false);
});
