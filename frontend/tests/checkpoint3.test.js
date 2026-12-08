import assert from "node:assert/strict";
import test from "node:test";
import { computeLocalWorkerImpact } from "../src/lib/impact.js";
import { POOCHHIYE_REFUSAL_HI, searchOfflineKb } from "../src/lib/poochhiye.js";
import { selectSunaiyeScript } from "../src/lib/sunaiye.js";
import { buildVoiceClarificationHi } from "../src/lib/syncClient.js";

test("selectSunaiyeScript routes triggers, age bands, and LBW to curated Hindi scripts", () => {
  assert.equal(selectSunaiyeScript({ trigger: "DIARRHOEA", ageBand: "6_24M" }).script_id, "SUN_03_DIARRHOEA_FEEDING");
  assert.equal(selectSunaiyeScript({ trigger: "SAM_WHZ", actionCode: "ACT_6_24M_RED" }).script_id, "SUN_05_NRC_COUNSELLING");
  assert.equal(selectSunaiyeScript({ trigger: "FLATLINE", ageBand: "6_24M" }).script_id, "SUN_06_FLATLINE_RECOVERY");
  assert.equal(selectSunaiyeScript({ trigger: "MISSED_VACCINE", ageBand: "6_24M" }).script_id, "SUN_09_VACCINE_TIMELY");
  assert.equal(selectSunaiyeScript({ trigger: "ROUTINE", ageBand: "0_6M", child: { lbw: true } }).script_id, "SUN_07_LBW_NEWBORN");
  assert.equal(selectSunaiyeScript({ trigger: "ROUTINE", ageBand: "0_6M", child: { lbw: false } }).script_id, "SUN_01_EBF_0_6M");
  assert.equal(selectSunaiyeScript({ trigger: "HCM_DROPOFF", ageBand: "36_72M" }).script_id, "SUN_08_PRESCHOOL_HCM_3_6Y");
});

test("computeLocalWorkerImpact enforces >= 21d clean interval and excludes practice rows", () => {
  const res = computeLocalWorkerImpact({
    asof: "2026-10-15",
    evaluatedChildren: [
      { child: { child_id: "chd_1", is_practice: false }, risk: { l1Class: "NORMAL", tier: "GREEN" } },
      { child: { child_id: "chd_2", is_practice: false }, risk: { l1Class: "NORMAL", tier: "YELLOW" } },
      { child: { child_id: "chd_3_short", is_practice: false }, risk: { l1Class: "NORMAL", tier: "GREEN" } },
      { child: { child_id: "chd_prac", is_practice: true }, risk: { l1Class: "NORMAL", tier: "GREEN" } },
    ],
    detailsMap: {
      chd_1: {
        measurements: [
          { date: "2026-09-20", tier: "YELLOW", dq_flagged: false },
          { date: "2026-10-15", tier: "GREEN", dq_flagged: false }, // 25 days apart -> counts as improved
        ],
        actions: [{ status: "RE_MEASURED" }, { status: "OPEN" }],
        counsellingPlays: [{ completed: true }],
      },
      chd_2: {
        measurements: [{ date: "2026-10-15", tier: "YELLOW", dq_flagged: false }],
        actions: [],
      },
      chd_3_short: {
        measurements: [
          { date: "2026-10-05", tier: "YELLOW", dq_flagged: false },
          { date: "2026-10-15", tier: "GREEN", dq_flagged: false }, // only 10 days < 21d -> NOT improved
          { date: "2026-09-01", tier: "YELLOW", dq_flagged: true }, // dq_flagged excluded
        ],
        actions: [{ status: "DONE" }],
      },
      chd_prac: {
        measurements: [
          { date: "2026-09-01", tier: "RED", dq_flagged: false },
          { date: "2026-10-15", tier: "GREEN", dq_flagged: false },
        ],
        actions: [{ status: "DONE" }],
      },
    },
  });

  assert.equal(res.children_followed, 3);
  assert.equal(res.flagged_early, 1);
  assert.equal(res.improved, 1);
  assert.equal(res.actions_closed, 2);
  assert.equal(res.actions_opened, 3);
  assert.equal(res.counselling_plays, 1);
});

test("Poochhiye offline KB retrieves grounded MoHFW snippets and refuses out-of-scope queries", () => {
  const cf = searchOfflineKb("6 महीने पर ऊपरी आहार कब शुरू करें?");
  assert.equal(cf.refused, false);
  assert.equal(cf.grounded, true);
  assert.ok(cf.citations.length >= 1 && cf.citations.length <= 2);

  const ors = searchOfflineKb("दस्त में ORS और जिंक कैसे दें");
  assert.equal(ors.refused, false);
  assert.ok(ors.citations.some((c) => /दस्त|ORS|जिंक/i.test(`${c.title_hi} ${c.content_hi}`)));

  for (const question of ["What to feed at 3 months?", "व्हाट टू फीड एट 3 मंथ्स"]) {
    const feeding = searchOfflineKb(question);
    assert.equal(feeding.citations[0].chunk_id, "KB_15_IYCF_EBF");
    assert.match(feeding.answer_en, /breast milk/);
  }

  const outOfScope = searchOfflineKb("cricket match score today ind vs aus");
  assert.equal(outOfScope.refused, true);
  assert.equal(outOfScope.grounded, false);
  assert.equal(outOfScope.answer_hi, POOCHHIYE_REFUSAL_HI);
  assert.equal(outOfScope.citations.length, 0);
});

test("buildVoiceClarificationHi emits targeted Hindi retry prompt for unclear or implausible weight", () => {
  const unclearPrompt = buildVoiceClarificationHi({
    extracted: { weight_kg: null },
    unclearFields: ["weight_kg"],
    prevWeightKg: 8.1,
  });
  assert.equal(
    unclearPrompt,
    "वजन स्पष्ट नहीं है (पिछला वजन 8.1 किलो था), कृपया वजन दोबारा बोलें या टाइप करें।",
  );

  const jumpPrompt = buildVoiceClarificationHi({
    extracted: { weight_kg: 12.6 },
    unclearFields: [],
    prevWeightKg: 8.1,
  });
  assert.ok(jumpPrompt && jumpPrompt.includes("8.1"));

  const okPrompt = buildVoiceClarificationHi({
    extracted: { weight_kg: 8.4 },
    unclearFields: [],
    prevWeightKg: 8.1,
  });
  assert.equal(okPrompt, null);
});
