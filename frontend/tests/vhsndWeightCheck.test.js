import assert from "node:assert/strict";
import test from "node:test";
import { validateMeasurementPlausibility } from "../src/lib/riskEngine.js";
import { assessWeighingSession, buildWeightCheckSamples } from "../src/lib/vhsndWeightCheck.js";

const session = { session_id: "session", ward_id: "ward_3", session_date: "2026-10-15", mode: "LIVE", scale_label: "AWC-1" };

function fixture(offsets, historicalGain = 0.2) {
  return offsets.flatMap((offset, index) => {
    const childId = `child-${index}`;
    const row = { ward_id: "ward_3", child_id: childId };
    return [
      ...["2026-07-15", "2026-08-15", "2026-09-15"].map((date, month) => ({
        ...row, date, weight_kg: 8 + index * 0.2 + month * historicalGain,
      })),
      {
        ...row, date: session.session_date, session_id: session.session_id, meas_id: `measure-${index}`,
        weight_kg: 8 + index * 0.2 + 3 * historicalGain + offset, tier: index === 0 ? "RED" : "GREEN",
      },
    ];
  });
}

test("VHSND detects shared shifts missed by the current measurement guardian and preserves urgent readings", () => {
  const readings = fixture([-0.6, -0.6, -0.6, -0.6, 0, 0]);
  const before = structuredClone(readings);
  const result = assessWeighingSession(session, readings);
  assert.equal(result.state, "SHIFT");
  assert.equal(result.direction, "LOWER");
  assert.equal(result.eligible_count, 6);
  assert.equal(result.shifted_count, 4);
  for (let index = 0; index < readings.length; index += 4) {
    const previous = readings[index + 2];
    const original = readings[index + 3];
    const guardian = validateMeasurementPlausibility({ weight_kg: original.weight_kg, len_ht_cm: 76 }, previous, 14, "en");
    assert.deepEqual(guardian, { warnings: [], errors: [] });
  }
  const samples = buildWeightCheckSamples(result, () => 0.99);
  assert.equal(new Set(samples.map((row) => row.meas_id)).size, 3);
  assert.ok(samples.some((row) => row.meas_id === "measure-5"));
  assert.ok(samples.every((row) => row.repeat_kg === null));
  assert.deepEqual(readings, before);
});

test("VHSND distinguishes normal growth, a single typo, and sparse data; ignores later and wrong-ward readings", () => {
  assert.equal(assessWeighingSession(session, fixture([0, 0, 0, 0, 0, 0], 0.5)).state, "NO_SHIFT");
  assert.equal(assessWeighingSession(session, fixture([-2, 0, 0, 0, 0])).state, "NO_SHIFT");
  assert.equal(assessWeighingSession(session, fixture([-0.6, -0.6, -0.6, -0.6])).state, "INSUFFICIENT");
  const readings = fixture([0.7, 0.7, 0.7, 0.7, 0.7]);
  readings.push({ ...readings[0], date: "2026-11-01", weight_kg: 30 });
  readings.push({ ...readings[3], ward_id: "ward_4", child_id: "other", meas_id: "other" });
  const result = assessWeighingSession(session, readings);
  assert.equal(result.direction, "UPPER");
  assert.equal(result.eligible_count, 5);
  assert.equal(assessWeighingSession({ ...session, scale_label: null }, readings), null);
});
