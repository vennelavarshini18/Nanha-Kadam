import assert from "node:assert/strict";
import test from "node:test";
import { contextualGainWarning, evaluateChildRisk } from "../src/lib/riskEngine.js";

const asof = "2026-10-15";
const child = { child_id: "chd_integrity", dob: "2025-01-01", sex: "M" };
const prior = { child_id: child.child_id, date: "2026-09-10", weight_kg: 7.4 };
const thr = ["2026-08", "2026-09"].map((period) => ({ period, collected: false, miss_reason: "FAMILY_ABSENT" }));
const input = { childId: child.child_id, asof, weight: 8.0, measurements: [prior], thr };

test("offline contextual gain advisory matches the backend at the time and weight boundaries", () => {
  assert.deepEqual(contextualGainWarning(input), {
    code: "GAIN_DESPITE_THR_ILLNESS",
    message_en: "Unusual weight gain inconsistent with illness/THR log",
    message_hi: "असामान्य वजन वृद्धि — बीमारी/राशन रिकॉर्ड से मेल नहीं खाती",
  });
  assert.equal(contextualGainWarning({ ...input, weight: 7.9 }), null);
  assert.equal(contextualGainWarning({ ...input, asof: "2026-10-16" }), null);
  assert.equal(contextualGainWarning({
    ...input, thr: [thr[0], { ...thr[1], miss_reason: "STOCKOUT" }],
  }), null);
  assert.equal(contextualGainWarning({
    ...input, thr: [], illness: [{ start: "2026-10-16", type: "DIARRHOEA" }],
  }), null);
  assert.equal(contextualGainWarning({
    ...input, thr: [], illness: [{ start: "2026-10-01", type: "DIARRHOEA" }],
  }).code, "GAIN_DESPITE_THR_ILLNESS");
});

test("an advisory leaves SAM classification and tier intact", () => {
  const latest = { ...prior, date: asof, weight_kg: 8, len_ht_cm: 80, muac_cm: 11, z_wfh: -3.2 };
  const output = evaluateChildRisk({ child, asof, measurements: [prior, latest], thr });
  assert.equal(output.tier, "RED");
  assert.equal(output.l1Class, "SAM");
  assert.equal(output.dataQualityWarnings[0].code, "GAIN_DESPITE_THR_ILLNESS");
});
