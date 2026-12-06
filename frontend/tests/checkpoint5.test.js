import assert from "node:assert/strict";
import test from "node:test";
import {
  buildWardEwmaHistory,
  compute3MonthThrBreakdown,
  computeEwmaSeries,
  computeEwmaUcl,
  computeLocalVisitsSummary,
  detectWardHeapingShare,
} from "../src/lib/ewmaCluster.js";
import {
  getAllFeatureFlags,
  resetFeatureFlags,
  setFeatureFlags,
} from "../src/lib/features.js";
import { classifyGpsDistance } from "../src/lib/geoHelper.js";
import {
  evaluateChildRisk,
  validateMeasurementPlausibility,
} from "../src/lib/riskEngine.js";
import {
  computeWhatIfSimulation,
  getLocalFoodSuggestions,
  planHomeVisitRoute,
} from "../src/lib/stretchFeatures.js";

test("F1 EWMA series, UCL, 12-week ward history & clusterAlert fire consistently", () => {
  const series = computeEwmaSeries([0.05, 0.05, 0.25], 0.3, 0.05);
  assert.equal(series.length, 3);
  assert.equal(series[0], 0.05);
  assert.ok(series[2] > 0.10 && series[2] < 0.15);

  const ucl = computeEwmaUcl(0.05, 25, 0.3, 2.7);
  assert.ok(ucl > 0.05 && ucl < 0.25);

  // Build 25 non-practice ward_3 children with baseline flat weights then an as-of week spike (8/25 = 32%)
  const evaluatedChildren = [];
  const detailsMap = {};
  for (let i = 0; i < 25; i++) {
    const cid = `chd_ew_${i}`;
    const isSpiked = i < 8;
    evaluatedChildren.push({
      child: { child_id: cid, ward_id: "ward_3", dob: "2024-06-01", sex: "F", is_practice: false },
      risk: {
        tier: isSpiked ? "YELLOW" : "GREEN",
        l1Class: "NORMAL",
        l2Flags: isSpiked ? ["FLATLINE"] : [],
      },
    });
    detailsMap[cid] = {
      measurements: [
        { meas_id: `m_${i}_1`, child_id: cid, date: "2026-08-01", weight_kg: 9.0, l1_class: "NORMAL", tier: "GREEN" },
        { meas_id: `m_${i}_2`, child_id: cid, date: "2026-09-15", weight_kg: 9.4, l1_class: "NORMAL", tier: "GREEN" },
        // Future record beyond asof should be excluded
        { meas_id: `m_${i}_fut`, child_id: cid, date: "2026-10-25", weight_kg: 8.5, l1_class: "NORMAL", tier: "RED" },
      ],
      illness: [],
    };
  }
  // Practice child should be ignored (ops_scope)
  evaluatedChildren.push({
    child: { child_id: "chd_practice_ignored", ward_id: "ward_3", is_practice: true },
    risk: { tier: "RED", l1Class: "NORMAL", l2Flags: ["FLATLINE"] },
  });

  const hist = buildWardEwmaHistory({
    wardId: "ward_3",
    evaluatedChildren,
    detailsMap,
    asof: "2026-10-15",
    weeks: 12,
  });

  assert.equal(hist.points.length, 12);
  assert.equal(hist.points[11].total, 25);
  assert.equal(hist.points[11].flagged, 8);
  assert.equal(hist.clusterAlert, true);
  assert.ok(hist.ewma > hist.baselineRate);
});

test("F9 detectWardHeapingShare catches >=40% digit rounding and generates coaching draft", () => {
  const evaluatedChildren = Array.from({ length: 22 }, (_, i) => ({
    child: { child_id: `chd_hp_${i}`, ward_id: "ward_2", is_practice: false },
  }));
  const detailsMap = {};
  for (let i = 0; i < 22; i++) {
    // 14 out of 22 end in .0 (63.6% > 40%)
    const weight = i < 14 ? 9.0 : 9.3;
    detailsMap[`chd_hp_${i}`] = {
      measurements: [{ meas_id: `mh_${i}`, date: "2026-10-01", weight_kg: weight }],
    };
  }

  const res = detectWardHeapingShare({
    wardId: "ward_2",
    wardLabel: "W2 · Ramganj",
    evaluatedChildren,
    detailsMap,
    asof: "2026-10-15",
  });

  assert.equal(res.total, 22);
  assert.equal(res.isHeaping, true);
  assert.equal(res.topDigit, 0);
  assert.ok(res.sharePct > 60);
  assert.match(res.coachingDraftHi, /W2 · Ramganj/);
});

test("F10 compute3MonthThrBreakdown returns max 3 sorted months respecting asof & practice scope", () => {
  const evaluatedChildren = [
    { child: { child_id: "c1", is_practice: false } },
    { child: { child_id: "c_prac", is_practice: true } },
  ];
  const detailsMap = {
    c1: {
      thr: [
        { thr_id: "t1", period: "2026-06", collected: true },
        { thr_id: "t2", period: "2026-07", collected: false, miss_reason: "STOCKOUT" },
        { thr_id: "t3", period: "2026-08", collected: false, miss_reason: "MIGRATED" },
        { thr_id: "t4", period: "2026-09", collected: false, miss_reason: "FAMILY_ABSENT" },
        { thr_id: "t5", period: "2026-11", collected: true }, // after asof 2026-10-15
        { thr_id: "t_del", period: "2026-09", collected: true, deleted_at: "2026-10-01" },
      ],
    },
    c_prac: {
      thr: [{ thr_id: "tp", period: "2026-09", collected: false, miss_reason: "STOCKOUT" }],
    },
  };

  const rows = compute3MonthThrBreakdown({
    evaluatedChildren,
    detailsMap,
    asof: "2026-10-15",
  });

  assert.deepEqual(rows.map((r) => r.period), ["2026-07", "2026-08", "2026-09"]);
  assert.equal(rows[0].stockout, 1);
  assert.equal(rows[1].migrated, 1);
  assert.equal(rows[2].familyAbsent, 1);
  assert.equal(rows[2].total, 1);
});

test("F17 MUAC Band Tap catches 2-band tape conflict, confirms missing cm, and flags SAM_MUAC under flag", () => {
  resetFeatureFlags();
  try {
    const conflict = validateMeasurementPlausibility(
      { weight_kg: 8.8, len_ht_cm: 75, muac_cm: 13.5, muac_band: "RED" },
      null,
      14,
      "hi",
    );
    assert.ok(conflict.errors.length > 0, "Expected blocking error for RED tape with 13.5 cm MUAC");

    const greenLowConflict = validateMeasurementPlausibility(
      { weight_kg: 7.2, len_ht_cm: 75, muac_cm: 10.8, muac_band: "GREEN" },
      null,
      14,
      "hi",
    );
    assert.ok(greenLowConflict.errors.length > 0, "Expected blocking error for GREEN tape with 10.8 cm MUAC");

    const bandOnlyWarn = validateMeasurementPlausibility(
      { weight_kg: 8.5, len_ht_cm: 75, muac_cm: null, muac_band: "RED" },
      null,
      14,
      "hi",
    );
    assert.equal(bandOnlyWarn.errors.length, 0);
    assert.ok(bandOnlyWarn.warnings.some((w) => w.includes("फिर से नापें")));

    setFeatureFlags({ muac_band: true });
    const child = { child_id: "chd_muac_band", dob: "2025-06-01", sex: "F", enrolled: "2025-07-01" };
    const risk = evaluateChildRisk({
      child,
      measurements: [
        { meas_id: "mb_1", child_id: "chd_muac_band", date: "2026-09-15", weight_kg: 8.2, len_ht_cm: 74, z_wfh: -1.1 },
        { meas_id: "mb_2", child_id: "chd_muac_band", date: "2026-10-15", weight_kg: 8.3, len_ht_cm: 74.5, z_wfh: -1.0, muac_cm: null, muac_band: "RED" },
      ],
      attendance: [],
      thr: [],
      immunisation: [],
      illness: [],
      asof: "2026-10-15",
    });

    assert.equal(risk.tier, "RED");
    assert.equal(risk.trigger, "SAM_MUAC");
    assert.match(risk.reasonHi, /MUAC लाल पट्टी/);
    assert.ok(risk.l3Features && typeof risk.l3Features.z_wfh === "number");
  } finally {
    resetFeatureFlags();
  }
});

test("F14 What-If Simulator maintains monotone reduction, non-mutation & disclaimer", () => {
  const child = { child_id: "chd_wi_1", dob: "2024-12-01", sex: "M", enrolled: "2025-01-01" };
  const risk = evaluateChildRisk({
    child,
    measurements: [
      { meas_id: "w1", child_id: "chd_wi_1", date: "2026-09-01", weight_kg: 8.8, len_ht_cm: 80, z_wfh: -1.6 },
      { meas_id: "w2", child_id: "chd_wi_1", date: "2026-10-15", weight_kg: 8.7, len_ht_cm: 80.4, z_wfh: -1.8 },
    ],
    attendance: [
      { attendance_id: "wa1", child_id: "chd_wi_1", date: "2026-10-01", present: false, lethargic: false },
      { attendance_id: "wa2", child_id: "chd_wi_1", date: "2026-10-05", present: false, lethargic: false },
    ],
    thr: [
      { thr_id: "wt1", child_id: "chd_wi_1", period: "2026-09", collected: false, miss_reason: "STOCKOUT" },
      { thr_id: "wt2", child_id: "chd_wi_1", period: "2026-10", collected: false, miss_reason: "STOCKOUT" },
    ],
    immunisation: [
      { imm_id: "wi1", child_id: "chd_wi_1", vaccine: "MR-1", due: "2026-05-01", given: null, status: "OVERDUE" },
    ],
    illness: [
      { illness_id: "will1", child_id: "chd_wi_1", start: "2026-10-08", end: "2026-10-12", diarrhoea: true, fever: true },
    ],
    asof: "2026-10-15",
  });

  const beforeTier = risk.tier;
  const beforeThrStreak = risk.l3Features.thr_missed_streak_family;

  const oneChange = computeWhatIfSimulation(risk, { thrCollected: true });
  const allChanges = computeWhatIfSimulation(risk, {
    thrCollected: true,
    attendanceImproved: true,
    vaccinesUpToDate: true,
    illnessPrevented: true,
  });

  assert.ok(oneChange.p30After <= oneChange.p30Before);
  assert.ok(allChanges.p30After <= oneChange.p30After);
  assert.ok(allChanges.delta >= 0);
  assert.ok(["LOW_CHANGE", "SOME_DROP", "STRONG_DROP"].includes(allChanges.band));
  assert.match(allChanges.disclaimer_hi, /अनुमान/);
  assert.equal(risk.tier, beforeTier, "What-If must never mutate real tier");
  assert.equal(risk.l3Features.thr_missed_streak_family, beforeThrStreak, "What-If must not mutate l3Features");
});

test("F15 Local-Food Advice enforces EBF safety <6 months and caps at 3 age-safe suggestions", () => {
  const infantFoods = getLocalFoodSuggestions({ ageMonths: 4, trigger: "SAM_WAZ" });
  assert.ok(infantFoods.length >= 1 && infantFoods.length <= 3);
  for (const f of infantFoods) {
    assert.ok(f.min_months <= 4 && f.max_months >= 4);
    assert.notEqual(f.kb_snippet_id, "KB_16_IYCF_COMP_FEED");
  }

  const toddlerFoods = getLocalFoodSuggestions({ ageMonths: 14, trigger: "THR_MISSED" });
  assert.equal(toddlerFoods.length, 3);
  for (const f of toddlerFoods) {
    assert.ok(f.min_months <= 14 && f.max_months >= 14);
  }

  const excluded = getLocalFoodSuggestions({
    ageMonths: 14,
    trigger: "THR_MISSED",
    excludeIds: [toddlerFoods[0].food_id],
  });
  assert.ok(!excluded.some((f) => f.food_id === toddlerFoods[0].food_id));
});

test("F16 Route Planner prioritizes RED children first, shortens crossing paths via 2-opt, and handles fallback", () => {
  const startPin = { lat: 26.85, lng: 80.95 };
  const items = [
    { child: { child_id: "y_near", household_id: "hh_y" }, risk: { tier: "YELLOW" } },
    { child: { child_id: "r1", household_id: "hh_r1" }, risk: { tier: "RED" } },
    { child: { child_id: "r2", household_id: "hh_r2" }, risk: { tier: "RED" } },
    { child: { child_id: "r3", household_id: "hh_r3" }, risk: { tier: "RED" } },
    { child: { child_id: "r4", household_id: "hh_r4" }, risk: { tier: "RED" } },
  ];
  // Intentionally zigzag RED house pins so naive order is longer than nearest-neighbour + 2-opt
  const households = {
    hh_y: { lat: 26.8501, lng: 80.9501 }, // right next to AWC, but YELLOW!
    hh_r1: { lat: 26.860, lng: 80.960 },
    hh_r2: { lat: 26.851, lng: 80.951 },
    hh_r3: { lat: 26.861, lng: 80.961 },
    hh_r4: { lat: 26.852, lng: 80.952 },
  };

  const planned = planHomeVisitRoute({ startPin, items, households, maxVisits: 8 });
  assert.equal(planned.usedPins, true);
  assert.equal(planned.stops.length, 5);
  // RED items strictly precede YELLOW even though hh_y is closest
  assert.equal(planned.stops[4].item.child.child_id, "y_near");
  assert.ok(planned.totalDistanceKm <= planned.naiveDistanceKm);
  assert.ok(planned.savedPct >= 0);
  assert.ok(planned.estWalkMinutes >= 1);

  const fallback = planHomeVisitRoute({
    startPin,
    items: items.slice(0, 2),
    households: { hh_y: { lat: 26.8501, lng: 80.9501 } }, // only 1 pin
  });
  assert.equal(fallback.usedPins, false);
  assert.equal(fallback.stops.length, 2);
});

test("Gate G1: Stretch flags default false and GPS/visits omit raw lat/lng", () => {
  resetFeatureFlags();
  const flags = getAllFeatureFlags();
  assert.equal(flags.whatif, false);
  assert.equal(flags.foods, false);
  assert.equal(flags.route, false);
  assert.equal(flags.muac_band, false);

  const gpsCheck = classifyGpsDistance(120, 40);
  assert.equal(gpsCheck.gps_status, "VERIFIED");
  assert.equal(gpsCheck.dist_bucket, "<=150m");
  assert.equal("lat" in gpsCheck, false);
  assert.equal("lng" in gpsCheck, false);

  const summary = computeLocalVisitsSummary({
    evaluatedChildren: [{ child: { child_id: "c_v1", ward_id: "ward_3", is_practice: false } }],
    detailsMap: {
      c_v1: {
        visits: [{ visit_id: "v1", planned: "2026-10-14", gps_status: "VERIFIED", gps_dist_m: 45 }],
      },
    },
    asof: "2026-10-15",
  });
  assert.equal(summary.total_visits, 1);
  assert.equal(summary.verified_count, 1);
  assert.equal(summary.verified_pct, 100);
  assert.equal(JSON.stringify(summary).includes("lat"), false);
  assert.equal(JSON.stringify(summary).includes("lng"), false);
});
