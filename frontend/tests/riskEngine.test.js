import assert from "node:assert/strict";
import test from "node:test";
import actionLibrary from "../../content/action_library.json" with { type: "json" };
import { resetFeatureFlags, setFeatureFlags } from "../src/lib/features.js";
import {
  computeWhoWeightAtZ,
  computeWhoWfhZ,
  evaluateChildRisk,
  forecastWeeksToMam,
  LENGTH_HEIGHT_OFFSET_CM,
  LENGTH_TO_HEIGHT_AGE_DAYS,
  mergeLayeredTier,
  normalizeLenHt,
  parseHindiVoiceUtterance,
  scoreCompactL3,
} from "../src/lib/riskEngine.js";

test("forecast z-scores convert to weights at the entered length or height", () => {
  for (const reference of [
    { sex: "F", ageDays: 250, lenHtCm: 71, measType: "LENGTH" },
    { sex: "M", ageDays: 800, lenHtCm: 86, measType: "HEIGHT" },
  ]) {
    for (const z of [-4, -2, 0, 2, 4]) {
      const weightKg = computeWhoWeightAtZ(z, reference);
      assert.equal(computeWhoWfhZ({ ...reference, weightKg }), z);
    }
  }
  assert.equal(computeWhoWeightAtZ(0, { ageDays: 250, lenHtCm: 130 }), null);
});

test("24-month switch: < 731 days uses LENGTH (WFL), >= 731 days uses HEIGHT (WFH)", () => {
  const under24 = normalizeLenHt(85.0, LENGTH_TO_HEIGHT_AGE_DAYS - 1, null);
  assert.equal(under24.expectedType, "LENGTH");
  assert.equal(under24.adjustedCm, 85.0);

  const at24 = normalizeLenHt(85.0, LENGTH_TO_HEIGHT_AGE_DAYS, null);
  assert.equal(at24.expectedType, "HEIGHT");
  assert.equal(at24.adjustedCm, 85.0);

  // WFL vs WFH LMS tables produce slightly different z-scores at the 730/731 boundary
  const zWfl = computeWhoWfhZ({ sex: "M", ageDays: 730, weightKg: 11.5, lenHtCm: 85.0, measType: "LENGTH" });
  const zWfh = computeWhoWfhZ({ sex: "M", ageDays: 731, weightKg: 11.5, lenHtCm: 85.0, measType: "HEIGHT" });
  assert.ok(typeof zWfl === "number" && typeof zWfh === "number");
  assert.notEqual(zWfl, zWfh);
});

test("0.7 cm length-to-height adjustment applies when meas_type mismatches age rule", () => {
  // >= 24m child measured lying down (LENGTH) -> subtract 0.7 cm for WFH lookup
  const adjDown = normalizeLenHt(85.7, 800, "LENGTH");
  assert.equal(adjDown.expectedType, "HEIGHT");
  assert.equal(adjDown.adjustmentAppliedCm, -LENGTH_HEIGHT_OFFSET_CM);
  assert.equal(adjDown.adjustedCm, 85.0);

  // < 24m child measured standing up (HEIGHT) -> add 0.7 cm for WFL lookup
  const adjUp = normalizeLenHt(84.3, 500, "HEIGHT");
  assert.equal(adjUp.expectedType, "LENGTH");
  assert.equal(adjUp.adjustmentAppliedCm, LENGTH_HEIGHT_OFFSET_CM);
  assert.equal(adjUp.adjustedCm, 85.0);

  const zAdjusted = computeWhoWfhZ({ sex: "M", ageDays: 800, weightKg: 11.5, lenHtCm: 85.7, measType: "LENGTH" });
  const zDirect = computeWhoWfhZ({ sex: "M", ageDays: 800, weightKg: 11.5, lenHtCm: 85.0, measType: "HEIGHT" });
  assert.equal(zAdjusted, zDirect);
});

test("WHO LMS z-score reproduces known median (z ≈ 0) and SD-2 cutoff", () => {
  // From wfl_boys.csv: at 45.0 cm, M = 2.441 (z = 0), SD2neg = 2.043 (z ≈ -2)
  const zMedian = computeWhoWfhZ({ sex: "M", ageDays: 10, weightKg: 2.441, lenHtCm: 45.0, measType: "LENGTH" });
  assert.ok(Math.abs(zMedian) < 0.01, `Expected z ~ 0, got ${zMedian}`);

  const zSd2Neg = computeWhoWfhZ({ sex: "M", ageDays: 10, weightKg: 2.043, lenHtCm: 45.0, measType: "LENGTH" });
  assert.ok(Math.abs(zSd2Neg - -2.0) < 0.02, `Expected z ~ -2.0, got ${zSd2Neg}`);
});

test("L1 safety floor and L2 STOCKOUT exclusion", () => {
  const child = { child_id: "chd_t1", dob: "2025-08-01", sex: "M" };
  const samByOedema = evaluateChildRisk({
    child,
    measurements: [{ measured_at: "2026-10-15T09:00:00Z", age_months: 14.5, weight_kg: 9.5, len_ht_cm: 76.0, oedema: true, z_wfh: 0.0 }],
  });
  assert.equal(samByOedema.l1Class, "SAM");
  assert.equal(samByOedema.tier, "RED");

  setFeatureFlags({ vaccines: false });
  let stockoutOnly;
  try {
    stockoutOnly = evaluateChildRisk({
      child,
      measurements: [{ measured_at: "2026-10-15T09:00:00Z", age_months: 14.5, weight_kg: 9.5, len_ht_cm: 76.0, oedema: false, z_wfh: 0.0 }],
      thr: [{ collected: false, miss_reason: "STOCKOUT" }],
      illness: [{ ill_id: "ill_1" }],
    });
  } finally {
    resetFeatureFlags();
  }
  assert.equal(stockoutOnly.tier, "GREEN");
  assert.ok(!stockoutOnly.l2Flags.includes("SILENT_DROPOFF"));
});

test("RED actions show the English referral guidance for the actual trigger and age band", () => {
  const asof = "2026-10-15";
  const dobByBand = {
    "0_6M": "2026-07-15",
    "6_24M": "2025-08-15",
    "24_36M": "2024-04-15",
    "36_72M": "2022-10-15",
  };
  const measurementsByTrigger = {
    SAM_WHZ: { z_wfh: -3.5 },
    SAM_MUAC: { muac_cm: 11.2 },
    SAM_OEDEMA: { oedema: true },
  };

  for (const action of actionLibrary.filter((item) => item.active && item.tier === "RED")) {
    const risk = evaluateChildRisk({
      child: { dob: dobByBand[action.age_band], sex: "M" },
      asof,
      measurements: [{ date: asof, ...measurementsByTrigger[action.trigger] }],
    });
    assert.equal(risk.tier, "RED", action.action_code);
    assert.equal(risk.action.action_code, action.action_code);
    assert.match(risk.action.action_title_en, /refer|immediate/i);
    assert.match(risk.action.action_detail_en, /refer|immediate assessment/i);
    assert.equal(risk.action.action_detail_en, action.action_detail_en);
  }
});

test("RED danger signs without matching catalogue copy still show urgent English guidance", (t) => {
  setFeatureFlags({ lethargy: true, vaccines: false });
  t.after(resetFeatureFlags);
  const asof = "2026-10-15";
  const risk = evaluateChildRisk({
    child: { dob: "2025-08-15", sex: "M" },
    asof,
    measurements: [{ date: asof, muac_cm: 12.2, z_wfh: -2.2 }],
    attendance: [{ date: asof, present: true, lethargic: true }],
  });
  assert.equal(risk.tier, "RED");
  assert.equal(risk.trigger, "DANGER_SIGN");
  assert.match(risk.reasonEn, /ANM\/PHC today/);
  assert.equal(risk.action.action_title_en, "Arrange urgent referral");
  assert.equal(risk.action.action_detail_en, "Arrange an urgent assessment and record the referral.");
});

test("voice extraction respects negation without dropping nearby positive findings", () => {
  const cases = [
    ["No fever, no oedema", false, []],
    ["बुखार और सूजन नहीं है, दस्त है", false, ["DIARRHOEA"]],
    ["bukhar nahi, sujan nahin, khansi hai", false, ["COUGH"]],
    ["No fever or edema, but cough is present", false, ["COUGH"]],
    ["No fever and oedema is present", true, []],
    ["बुखार है और सूजन है", true, ["FEVER"]],
    ["बुखार है, उल्टी नहीं है, सूजन नहीं है", false, ["FEVER"]],
  ];
  for (const [transcript, oedema, symptoms] of cases) {
    const draft = parseHindiVoiceUtterance(transcript);
    assert.equal(draft.oedema, oedema, transcript);
    assert.deepEqual(draft.symptoms, symptoms, transcript);
  }

  const measurementOnly = parseHindiVoiceUtterance("वजन 8.2 किलो लंबाई 72");
  assert.equal(measurementOnly.oedema, null);
  assert.equal(measurementOnly.weight_kg, 8.2);
  assert.equal(measurementOnly.len_ht_cm, 72);

  const conflicting = parseHindiVoiceUtterance("सूजन नहीं है, पैरों में सूजन है");
  assert.equal(conflicting.oedema, null);
  assert.deepEqual(conflicting.unclear_fields, ["oedema"]);
});

test("Compact L3 probabilities and Layered Authority (L3 can escalate, never downgrade L1)", () => {
  const highRisk = scoreCompactL3({ z_wfh: -2.8, muac_cm: 11.8, flatline_2m: 1, wt_gain_1m: -0.2 });
  assert.ok(highRisk.p30 > 0.5 && highRisk.p30 <= 1);
  assert.ok(highRisk.p60 > 0.5 && highRisk.p60 <= 1);

  // L1 SAM must stay RED even if L3 probabilities are 0
  assert.equal(mergeLayeredTier("SAM", [], 0.0, 0.0), "RED");
  // L1 MAM must stay at least YELLOW even if L3 is 0
  assert.equal(mergeLayeredTier("MAM", [], 0.0, 0.0), "YELLOW");
  // L1 NORMAL escalates when L3 crosses RED threshold
  assert.equal(mergeLayeredTier("NORMAL", [], 0.7, 0.75), "RED");

  // Trajectory forecast estimates weeks when z_wfh is falling toward -2.0
  const weeks = forecastWeeksToMam([
    { date: "2026-08-01", z_wfh: -1.1 },
    { date: "2026-09-01", z_wfh: -1.4 },
    { date: "2026-10-01", z_wfh: -1.7 },
  ]);
  assert.ok(typeof weeks === "number" && weeks >= 1);
});
