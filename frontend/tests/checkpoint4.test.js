import assert from "node:assert/strict";
import test from "node:test";
import {
  ABHYAS_CASES,
  runAbhyasCase,
  seedPracticeSandbox,
  submitAbhyasCaseAttempt,
} from "../src/lib/abhyas.js";
import { indiaDate, millisecondsUntilIndiaMidnight } from "../src/lib/calendarDate.js";
import { buildZScoreForecastSeries } from "../src/lib/forecastChart.js";
import { buildReplayDates, filterSectorDataByAsof, REPLAY_FRAME_COUNT } from "../src/lib/replay.js";
import { evaluateChildRisk } from "../src/lib/riskEngine.js";

test("the live date rolls over at midnight in India, including across a year boundary", () => {
  const beforeMidnight = new Date("2026-12-31T18:29:59.750Z");
  const midnight = new Date("2026-12-31T18:30:00.000Z");
  assert.equal(indiaDate(beforeMidnight), "2026-12-31");
  assert.equal(millisecondsUntilIndiaMidnight(beforeMidnight), 250);
  assert.equal(indiaDate(midnight), "2027-01-01");
  assert.equal(millisecondsUntilIndiaMidnight(midnight), 86_400_000);
});

function createInMemoryDexieMock() {
  const stores = {
    children: [],
    measurements: [],
    actions: [],
    practice_children: [],
    practice_measurements: [],
    practice_actions: [],
    practice_progress: [],
    practice_completion: [],
    training_progress: [],
    users: [{ user_id: "usr_aww_3", ward_id: "ward_3", abhyas_completed: false, training_status: "IN_PROGRESS" }],
    sync_queue: [],
  };

  function makeTable(name, pk) {
    return {
      async count() {
        return stores[name].length;
      },
      async toArray() {
        return [...stores[name]];
      },
      async clear() {
        stores[name] = [];
      },
      async get(id) {
        return stores[name].find((r) => r[pk] === id);
      },
      async put(row) {
        const idx = stores[name].findIndex((r) => r[pk] === row[pk]);
        if (idx >= 0) stores[name][idx] = row;
        else stores[name].push(row);
      },
      async bulkPut(rows) {
        for (const r of rows) {
          await this.put(r);
        }
      },
    };
  }

  return {
    stores,
    children: makeTable("children", "child_id"),
    measurements: makeTable("measurements", "meas_id"),
    actions: makeTable("actions", "action_id"),
    practice_children: makeTable("practice_children", "child_id"),
    practice_measurements: makeTable("practice_measurements", "meas_id"),
    practice_actions: makeTable("practice_actions", "action_id"),
    practice_progress: makeTable("practice_progress", "case_id"),
    practice_completion: makeTable("practice_completion", "case_id"),
    training_progress: makeTable("training_progress", "training_id"),
    users: makeTable("users", "user_id"),
    sync_queue: makeTable("sync_queue", "queue_id"),
  };
}

test("F13 buildReplayDates generates 13 weekly frames with zero future leakage", () => {
  const frames = buildReplayDates("2026-10-15");
  assert.equal(frames.length, REPLAY_FRAME_COUNT);
  assert.equal(frames[0], "2026-07-23");
  assert.equal(frames[12], "2026-10-15");

  const child = { child_id: "chd_rep_1", dob: "2025-07-15", sex: "M" };
  const fullData = {
    measurements: [
      { meas_id: "m1", child_id: "chd_rep_1", date: "2026-07-15", weight_kg: 8.6, len_ht_cm: 75.0, z_wfh: -0.9 },
      { meas_id: "m2", child_id: "chd_rep_1", date: "2026-08-15", weight_kg: 8.4, len_ht_cm: 75.5, z_wfh: -1.4 },
      { meas_id: "m3", child_id: "chd_rep_1", date: "2026-09-25", weight_kg: 7.4, len_ht_cm: 76.0, z_wfh: -3.2 },
    ],
    attendance: [
      { attendance_id: "a1", child_id: "chd_rep_1", date: "2026-08-15", present: true, lethargic: false },
      { attendance_id: "a2", child_id: "chd_rep_1", date: "2026-10-10", present: true, lethargic: true },
    ],
    immunisation: [
      { imm_id: "i1", child_id: "chd_rep_1", vaccine: "MR-1", due: "2026-08-01", given: "2026-10-05", status: "GIVEN", source: "CARD" },
    ],
  };

  const midAsof = frames[4]; // 2026-08-20
  const sliced = filterSectorDataByAsof(fullData, midAsof);
  assert.equal(sliced.measurements.length, 2);
  assert.equal(sliced.attendance.length, 1);
  assert.equal(sliced.immunisation[0].given, null);
  assert.equal(sliced.immunisation[0].status, "DUE");

  const replayScore = evaluateChildRisk({ child, ...sliced, asof: midAsof });
  const truncatedDbScore = evaluateChildRisk({
    child,
    measurements: fullData.measurements.slice(0, 2),
    attendance: fullData.attendance.slice(0, 1),
    immunisation: [{ imm_id: "i1", child_id: "chd_rep_1", vaccine: "MR-1", due: "2026-08-01", given: null, status: "DUE" }],
    asof: midAsof,
  });

  assert.equal(replayScore.tier, truncatedDbScore.tier);
  assert.equal(replayScore.trigger, truncatedDbScore.trigger);
  assert.equal(replayScore.p30, truncatedDbScore.p30);
});

test("F7 Abhyas all 8 cases pass on real engine, wrong answers yield hint ladder, and 0 outbox leaks", async () => {
  assert.equal(ABHYAS_CASES.length, 8);
  const mockDb = createInMemoryDexieMock();
  await seedPracticeSandbox({ storage: mockDb });
  assert.equal(mockDb.stores.practice_children.length, 8);
  assert.equal(mockDb.stores.children.length, 0);

  for (const c of ABHYAS_CASES) {
    // Deliberate wrong answer triggers progressive hint ladder
    const wrongTier = c.expectedTier === "RED" ? "GREEN" : "RED";
    const fail1 = runAbhyasCase(c, { tier: wrongTier, step: "WRONG_STEP" }, { attempt: 1 });
    const fail3 = runAbhyasCase(c, { tier: wrongTier, step: "WRONG_STEP" }, { attempt: 3 });
    assert.equal(fail1.passed, false, `${c.case_id} should fail wrong answer`);
    assert.equal(fail1.hint, c.hints_hi[0]);
    assert.equal(fail3.hint, c.hints_hi[2]);

    // Reference answer passes through real evaluateChildRisk engine
    const refAnswers = {
      tier: c.expectedTier,
      step: c.expectedStep,
      typoCaught: Boolean(c.requireL0TypoCaught),
      weight_kg: c.correctedInputs?.weight_kg ?? c.defaultInputs?.weight_kg,
      len_ht_cm: c.correctedInputs?.len_ht_cm ?? c.defaultInputs?.len_ht_cm,
      scriptId: c.expectedScriptId,
      audioPlayed: Boolean(c.expectedScriptId),
    };
    const res = await submitAbhyasCaseAttempt({
      caseId: c.case_id,
      answers: refAnswers,
      session: { scope: "AWW", wardId: "ward_3", userId: "usr_aww_3" },
      storage: mockDb,
    });
    assert.equal(res.passed, true, `${c.case_id} failed reference pass: ${res.feedback}`);
  }

  // Blank measurement fields trigger L0 errors instead of silently substituting corrected inputs
  const blankCase1 = runAbhyasCase(ABHYAS_CASES[0], {
    tier: "GREEN",
    step: "TYPO_REMEASURE",
    typoCaught: true,
    weight_kg: undefined,
    len_ht_cm: undefined,
  });
  assert.equal(blankCase1.passed, false);
  assert.ok(blankCase1.l0Check.errors.length > 0);

  // Real ward operational stores remain untouched
  assert.equal(mockDb.stores.children.length, 0);
  assert.equal(mockDb.stores.measurements.length, 0);
  assert.equal(mockDb.stores.actions.length, 0);
  assert.equal(mockDb.stores.users[0].abhyas_completed, true);

  assert.equal(mockDb.stores.sync_queue.length, 0);
  assert.equal(mockDb.stores.practice_completion.length, 8);
  assert.ok(mockDb.stores.practice_completion.every((row) => row.case_id && !("answers" in row)));
});

test("F11 buildZScoreForecastSeries computes Kalman trajectory and 80% projection band", () => {
  const child = { child_id: "chd_fc_1", dob: "2025-07-15", sex: "M" };
  const measurements = [
    { meas_id: "m1", date: "2026-07-15", weight_kg: 8.8, len_ht_cm: 76.0, z_wfh: -0.8 },
    { meas_id: "m2", date: "2026-08-15", weight_kg: 8.6, len_ht_cm: 76.5, z_wfh: -1.1 },
    { meas_id: "m3", date: "2026-09-15", weight_kg: 8.5, len_ht_cm: 77.0, z_wfh: -1.4 },
    { meas_id: "m4", date: "2026-10-15", weight_kg: 8.3, len_ht_cm: 77.5, z_wfh: -1.7 },
  ];
  const risk = evaluateChildRisk({ child, measurements, asof: "2026-10-15" });
  const series = buildZScoreForecastSeries({
    measurements,
    kalman: risk.kalman,
    forecast: risk.forecast,
    asof: "2026-10-15",
  });

  assert.equal(series.observed.length, 4);
  assert.equal(series.filtered.length, 4);
  assert.equal(series.hasProjection, true);
  assert.ok(series.yMin <= -3.0 && series.yMax >= 0);
  for (const pt of series.projection) {
    assert.ok(pt.zLow <= pt.zCenter && pt.zCenter <= pt.zHigh);
  }

  const noForecast = buildZScoreForecastSeries({ measurements, kalman: null, forecast: null, asof: "2026-10-15" });
  assert.equal(noForecast.hasProjection, false);

  // Part 2 §F11 Rule: hide forecast when L0 flags the latest point
  const dqFlaggedMeas = [
    ...measurements.slice(0, 3),
    { ...measurements[3], dq_flagged: true },
  ];
  const flaggedRisk = evaluateChildRisk({ child, measurements: dqFlaggedMeas, asof: "2026-10-15" });
  assert.equal(flaggedRisk.forecast, null);
});
