import assert from "node:assert/strict";
import test from "node:test";
import { resetFeatureFlags, setFeatureFlags } from "../src/lib/features.js";
import { evaluateChildRisk } from "../src/lib/riskEngine.js";

const child = { child_id: "child", sex: "M", dob: "2025-08-01" };

function reading(date, weight_kg, z_wfh, oedema = false) {
  return {
    date, measured_at: `${date}T08:00:00Z`, weight_kg, z_wfh, oedema,
    len_ht_cm: 75, age_days: 460, muac_cm: 13.3,
  };
}

test("the browser steps down from recorded oedema with a small weight dip and leaves the case on Watch", () => {
  setFeatureFlags({ vaccines: false, kalman_growth: true });
  try {
    const measurements = [reading("2026-11-01", 8.8, -1.5, true), reading("2026-11-04", 8.6, -1.1)];
    const risk = evaluateChildRisk({
      child, measurements: [...measurements].reverse(), asof: "2026-11-04",
    });
    assert.equal(risk.tier, "YELLOW");
    assert.equal(risk.tierTransition, "STEP_DOWN");
    assert.equal(risk.trigger, "POST_SAM_MONITORING");
    assert.match(risk.recoveryGateReason.en, /21 days/);
    assert.match(risk.recoveryGateReason.hi, /21 दिन/);
  } finally {
    resetFeatureFlags();
  }
});

test("the browser's bundled conformal interval holds Watch even with improving clean readings", () => {
  const measurements = [reading("2026-11-01", 8.8, 0.2), reading("2026-11-22", 9, 0.25)];
  const inputs = {
    child, measurements, asof: "2026-11-22",
    riskHistory: [{ child_id: child.child_id, asof: "2026-10-30", tier: "YELLOW" }],
  };
  try {
    setFeatureFlags({ vaccines: false, kalman_growth: true });
    const risk = evaluateChildRisk(inputs);
    assert.equal(risk.p30, 0);
    assert.equal(risk.p30Interval.high, 0.212);
    assert.equal(risk.tier, "YELLOW");
    assert.equal(risk.tierTransition, "HELD_RECOVERY");

    setFeatureFlags({ kalman_growth: false });
    assert.equal(evaluateChildRisk(inputs).tierTransition, "RECOVERED");
  } finally {
    resetFeatureFlags();
  }
});
