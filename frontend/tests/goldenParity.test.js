import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { resetFeatureFlags, setFeatureFlags } from "../src/lib/features.js";
import {
  calibrateConformalQuantile,
  computeKalmanForecast,
  conformalInterval,
  evaluateKalmanGrowth,
  kalmanTrajectory,
} from "../src/lib/kalmanGrowth.js";
import { evaluateChildRisk, mergeLayeredTier, scoreCompactL3 } from "../src/lib/riskEngine.js";
import { vaccineStatus } from "../src/lib/vaccines.js";

test("Kalman 1D trajectory matches closed-form two-step update and 80% forecast bounds", () => {
  // Hand-check exact analytical state for [0, 30] days and [-0.5, -1.0] z_obs
  const obsVar = 0.04;
  const procVarZ = 1e-4;
  const procVarV = 1e-6;
  const initVelVar = 1e-3;
  const dt = 30;
  const pPred00 = obsVar + dt * dt * initVelVar + procVarZ * dt; // 0.04 + 0.9 + 0.003 = 0.943
  const pPred10 = dt * initVelVar; // 0.03
  const s = pPred00 + obsVar; // 0.983
  const k0 = pPred00 / s;
  const k1 = pPred10 / s;
  const expectedZ = -0.5 + k0 * (-1.0 - -0.5);
  const expectedV = 0 + k1 * (-1.0 - -0.5);

  const k2 = kalmanTrajectory([0, 30], [-0.5, -1.0]);
  assert.ok(k2 !== null);
  assert.ok(Math.abs(k2.z_filtered - expectedZ) < 1e-12);
  assert.ok(Math.abs(k2.velocity_per_day - expectedV) < 1e-12);
  assert.ok(k2.velocity_std > 0);
  assert.ok(k2.flatline_prob > 0.5 && k2.flatline_prob <= 1);

  const declMeas = [
    { date: "2026-08-15", z_wfh: -0.5 },
    { date: "2026-09-15", z_wfh: -1.0 },
    { date: "2026-10-15", z_wfh: -1.5 },
  ];
  const fc = computeKalmanForecast(declMeas, "2026-10-15");
  assert.ok(fc !== null);
  assert.equal(fc.target, "MAM");
  assert.equal(fc.method, "kalman");
  assert.ok(fc.weeksLow >= 1 && fc.weeksLow <= fc.weeksHigh && fc.weeksHigh <= 12);

  // Improving trend returns null forecast
  const imprMeas = [
    { date: "2026-08-15", z_wfh: -1.5 },
    { date: "2026-09-15", z_wfh: -1.1 },
    { date: "2026-10-15", z_wfh: -0.7 },
  ];
  assert.equal(computeKalmanForecast(imprMeas, "2026-10-15"), null);
});

test("Split Conformal quantile calibration guarantees >= 90% finite-sample coverage and bounds", () => {
  const scores = Array.from({ length: 100 }, (_, idx) => (idx + 1) / 500); // 0.002 .. 0.200
  const qHat = calibrateConformalQuantile(scores, 0.1);
  const covered = scores.filter((s) => s <= qHat).length / scores.length;
  assert.ok(covered >= 0.9);

  const ivLow = conformalInterval(0.03, 0.08);
  assert.equal(ivLow.low, 0);
  assert.equal(ivLow.high, 0.11);

  const ivHigh = conformalInterval(0.95, 0.08);
  assert.equal(ivHigh.low, 0.87);
  assert.equal(ivHigh.high, 1);

  const l3 = scoreCompactL3({ z_wfh: -1.8, wt_gain_1m: -0.2, oedema: 0 });
  assert.ok(l3.p30 >= l3.p30Interval.low && l3.p30 <= l3.p30Interval.high);
  assert.ok(l3.p60 >= l3.p60Interval.low && l3.p60 <= l3.p60Interval.high);
});

test("F12 DANGER_SIGN 5-case truth table + TDZ regression + 1-level cap", () => {
  setFeatureFlags({ vaccines: false, lethargy: true });
  try {
    const child = { child_id: "chd_ds_1", dob: "2023-06-01", sex: "M", lbw: false };
    const healthyMeas = [
      { date: "2026-10-15", measured_at: "2026-10-15T09:00:00Z", age_days: 1232, age_months: 40.5, weight_kg: 14.0, len_ht_cm: 96.0, muac_cm: 13.5, oedema: false, z_wfh: 0.0 },
    ];

    // 1. 1x lethargic on healthy GREEN -> NO DANGER_SIGN, stays GREEN, sets gentle reminder (and no TDZ ReferenceError)
    const r1 = evaluateChildRisk({
      child,
      measurements: healthyMeas,
      attendance: [{ date: "2026-10-15", present: true, hcm_taken: true, lethargic: true }],
      asof: "2026-10-15",
    });
    assert.equal(r1.l2Flags.includes("DANGER_SIGN"), false);
    assert.equal(r1.tier, "GREEN");
    assert.equal(r1.singleLethargyReminder, true);

    // 2. 2x lethargic within 7 days on healthy GREEN -> DANGER_SIGN fires, GREEN -> YELLOW (1 level)
    const r2 = evaluateChildRisk({
      child,
      measurements: healthyMeas,
      attendance: [
        { date: "2026-10-12", present: true, hcm_taken: true, lethargic: true },
        { date: "2026-10-15", present: true, hcm_taken: true, lethargic: true },
      ],
      asof: "2026-10-15",
    });
    assert.ok(r2.l2Flags.includes("DANGER_SIGN"));
    assert.equal(r2.tier, "YELLOW");
    assert.equal(r2.singleLethargyReminder, false);

    // 3. 1x lethargic + active illness on GREEN -> DANGER_SIGN fires, GREEN -> YELLOW
    const r3 = evaluateChildRisk({
      child,
      measurements: healthyMeas,
      attendance: [{ date: "2026-10-15", present: true, hcm_taken: true, lethargic: true }],
      illness: [{ ill_id: "ill_1", start: "2026-10-14", type: "FEVER" }],
      asof: "2026-10-15",
    });
    assert.ok(r3.l2Flags.includes("DANGER_SIGN"));
    assert.equal(r3.tier, "YELLOW");

    // 4. 1x lethargic on MAM (YELLOW) -> DANGER_SIGN fires, raises YELLOW -> RED (1 level cap)
    const mamMeas = [
      { date: "2026-10-15", measured_at: "2026-10-15T09:00:00Z", age_days: 1232, age_months: 40.5, weight_kg: 10.5, len_ht_cm: 96.0, muac_cm: 12.1, oedema: false, z_wfh: -2.3 },
    ];
    const r4 = evaluateChildRisk({
      child,
      measurements: mamMeas,
      attendance: [{ date: "2026-10-15", present: true, hcm_taken: true, lethargic: true }],
      asof: "2026-10-15",
    });
    assert.ok(r4.l2Flags.includes("DANGER_SIGN"));
    assert.equal(r4.tier, "RED");

    // 5. Lethargic entry older than 7 days lookback does NOT fire
    const r5 = evaluateChildRisk({
      child,
      measurements: healthyMeas,
      attendance: [{ date: "2026-10-05", present: true, hcm_taken: true, lethargic: true }],
      asof: "2026-10-15",
    });
    assert.equal(r5.l2Flags.includes("DANGER_SIGN"), false);
    assert.equal(r5.tier, "GREEN");
  } finally {
    resetFeatureFlags();
  }
});

test("Pure asof slicing ignores future records and toggles kalman_growth safely", () => {
  setFeatureFlags({ vaccines: false, kalman_growth: true });
  try {
    const child = { child_id: "chd_asof", dob: "2025-02-01", sex: "F" };
    const measHistory = [
      { date: "2026-08-15", measured_at: "2026-08-15T09:00:00Z", age_months: 18.4, weight_kg: 9.6, len_ht_cm: 78, oedema: false, z_wfh: -0.4 },
      { date: "2026-09-15", measured_at: "2026-09-15T09:00:00Z", age_months: 19.4, weight_kg: 9.3, len_ht_cm: 79, oedema: false, z_wfh: -1.0 },
      { date: "2026-10-15", measured_at: "2026-10-15T09:00:00Z", age_months: 20.4, weight_kg: 8.9, len_ht_cm: 80, oedema: false, z_wfh: -1.6 },
      // Future SAM drop after asof must be invisible when scoring at 2026-10-15
      { date: "2026-11-15", measured_at: "2026-11-15T09:00:00Z", age_months: 21.4, weight_kg: 7.4, len_ht_cm: 80, oedema: true, z_wfh: -3.4 },
    ];
    const atOct = evaluateChildRisk({ child, measurements: measHistory, asof: "2026-10-15" });
    assert.equal(atOct.l1Class, "NORMAL");
    assert.ok(atOct.kalman !== null);
    assert.equal(atOct.forecast?.method, "kalman");

    const atNov = evaluateChildRisk({ child, measurements: measHistory, asof: "2026-11-15" });
    assert.equal(atNov.l1Class, "SAM");
    assert.equal(atNov.tier, "RED");
  } finally {
    resetFeatureFlags();
  }
});

test("Golden vector runner binds automatically when contract-tests/golden/*.json exist", () => {
  const goldenDir = new URL("../../contract-tests/golden/", import.meta.url);
  if (!existsSync(goldenDir)) {
    assert.ok(true, "contract-tests/golden/ not yet generated by P1");
    return;
  }

  for (const file of readdirSync(goldenDir).filter((f) => f.endsWith(".json"))) {
    const vectors = JSON.parse(readFileSync(new URL(file, goldenDir), "utf8"));
    for (const vec of vectors) {
      if (file === "kalman.json" && vec.input?.dates_days && vec.input?.z_obs) {
        const got = kalmanTrajectory(vec.input.dates_days, vec.input.z_obs);
        assert.ok(Math.abs(got.z_filtered - vec.expected.z_filtered) <= 1e-6, `${vec.id} z_filtered`);
        assert.ok(Math.abs(got.velocity_per_day - vec.expected.velocity_per_day) <= 1e-6, `${vec.id} velocity`);
      } else if (file === "merge_tier.json" && vec.input) {
        const got = mergeLayeredTier(
          vec.input.l1_class,
          vec.input.l2_flags || [],
          vec.input.p30 ?? 0,
          vec.input.p60 ?? 0,
        );
        assert.equal(got, vec.expected.tier, `${vec.id} tier`);
      } else if (file === "vaccine_status.json" && vec.input) {
        const got = vaccineStatus(vec.input);
        assert.equal(got, vec.expected.status, `${vec.id} status`);
      }
    }
  }
});
