import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { assessGrowthReading, conformalInterval, kalmanTrajectory } from "../src/lib/kalmanGrowth.js";

test("guided recheck compares a proposed reading with prior clean measurements", () => {
  const clean = ["2026-08-01", "2026-08-20", "2026-09-10"].map((date) => ({ date, z_wfh: -0.6 }));
  const history = [...clean, { date: "2026-09-18", z_wfh: -4, dq_flagged: true }];
  assert.equal(assessGrowthReading(history, "2026-09-20", -0.65).needsRecheck, false);
  const anomalous = assessGrowthReading(history, "2026-09-20", -2.4);
  assert.equal(anomalous.needsRecheck, true);
  assert.ok(anomalous.observedZ < anomalous.expected - anomalous.recheckDelta);
  assert.equal(assessGrowthReading(clean.slice(0, 2), "2026-09-20", -2.4), null);
});
import { evaluateChildRisk, scoreCompactL3 } from "../src/lib/riskEngine.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const GOLDEN_PATH = path.resolve(__dirname, "../../contract-tests/golden/kalman.json");

test("JS kalmanTrajectory matches Python golden contract cases", () => {
  const vectors = JSON.parse(fs.readFileSync(GOLDEN_PATH, "utf-8"));
  assert.ok(Array.isArray(vectors) && vectors.length === 4);

  for (const vec of vectors) {
    const actual = kalmanTrajectory(vec.input.dates_days, vec.input.z_obs);
    const exp = vec.expected;

    assert.ok(
      Math.abs(actual.z_filtered - exp.z_filtered) < 1e-5,
      `${vec.id} z_filtered mismatch: ${actual.z_filtered} vs ${exp.z_filtered}`,
    );
    assert.ok(
      Math.abs(actual.velocity_per_day - exp.velocity_per_day) < 1e-6,
      `${vec.id} velocity_per_day mismatch: ${actual.velocity_per_day} vs ${exp.velocity_per_day}`,
    );
    assert.ok(
      Math.abs(actual.velocity_std - exp.velocity_std) < 1e-6,
      `${vec.id} velocity_std mismatch: ${actual.velocity_std} vs ${exp.velocity_std}`,
    );
    assert.ok(
      Math.abs(actual.flatline_prob - exp.flatline_prob) < 1e-4,
      `${vec.id} flatline_prob mismatch: ${actual.flatline_prob} vs ${exp.flatline_prob}`,
    );
  }
});

test("conformalInterval clamps to [0, 1] and scoreCompactL3 returns calibrated intervals", () => {
  assert.deepEqual(conformalInterval(0.1, 0.25), { low: 0, high: 0.35, q: 0.25 });
  assert.deepEqual(conformalInterval(0.9, 0.25), { low: 0.65, high: 1, q: 0.25 });

  const l3 = scoreCompactL3({ age_days: 400, z_wfh: -1.6, flatline_2m: 1 });
  assert.equal(l3.p30Interval.q, 0.212);
  assert.equal(l3.p60Interval.q, 0.276);
  assert.ok(l3.p30Interval.low <= l3.p30 && l3.p30 <= l3.p30Interval.high);
  assert.ok(l3.p60Interval.low <= l3.p60 && l3.p60 <= l3.p60Interval.high);
});

test("evaluateChildRisk attaches Kalman trajectory and conformal intervals when enabled", () => {
  const child = { child_id: "chd_kalman_1", dob: "2025-07-15", sex: "M" };
  const measurements = [
    { meas_id: "m1", date: "2026-07-15", weight_kg: 8.8, len_ht_cm: 76.0, z_wfh: -0.9 },
    { meas_id: "m2", date: "2026-08-15", weight_kg: 8.6, len_ht_cm: 76.5, z_wfh: -1.2 },
    { meas_id: "m3", date: "2026-09-15", weight_kg: 8.5, len_ht_cm: 77.0, z_wfh: -1.5 },
    { meas_id: "m4", date: "2026-10-15", weight_kg: 8.4, len_ht_cm: 77.5, z_wfh: -1.8 },
  ];

  const risk = evaluateChildRisk({ child, measurements, asof: "2026-10-15" });
  assert.ok(risk.kalman !== null);
  assert.equal(risk.kalman.n_points, 4);
  assert.ok(risk.forecast !== null);
  assert.equal(risk.forecast.target, "MAM");
  assert.ok(risk.p30Interval && typeof risk.p30Interval.low === "number");
});
