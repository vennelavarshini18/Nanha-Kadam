import assert from "node:assert/strict";
import test from "node:test";
import coaching from "../../content/impact_coaching.json" with { type: "json" };
import { computeLocalImpactFeedback, computeLocalWorkerImpact, describeImpactFocus, firstImpactSentence } from "../src/lib/impact.js";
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

test("offline impact coaching changes focus and guidebook citations with ward signals", () => {
  const child = { child_id: "chd_1", ward_id: "ward_3" };
  for (const [trigger, topic] of [["FLATLINE", "WHO_GROWTH_VELOCITY"], ["MISSED_VACCINE", "UIP_6_10_14_WEEKS"]]) {
    const result = computeLocalImpactFeedback({
      stats: { children_followed: 1 }, asof: "2026-10-15",
      evaluatedChildren: [{ child, risk: { l2Flags: [trigger] } }],
    });
    assert.equal(result.feedback_mode, "DETERMINISTIC_RAG");
    assert.deepEqual(result.top_triggers, [trigger]);
    assert.equal(result.feedback_hi, coaching.singular_achievements.children_followed[0].replace("{count}", "1"));
    assert.equal(result.next_focus_hi, coaching.focus[trigger].text[0]);
    assert.ok(result.citations.some((row) => row.topic === topic));
  }
});

test("offline impact uses only the selected ward and date and keeps supply gaps separate", () => {
  const rows = [
    { child: { child_id: "wardChild", ward_id: "ward_3" } },
    { child: { child_id: "practice", ward_id: "ward_3", is_practice: true }, risk: { trigger: "DANGER_SIGN" } },
    { child: { child_id: "otherWard", ward_id: "ward_4" }, risk: { trigger: "SAM_WHZ" } },
    { child: { child_id: "deleted", ward_id: "ward_3", deleted_at: "2026-10-10" }, risk: { trigger: "DANGER_SIGN" } },
    { child: { child_id: "future", ward_id: "ward_3", enrolled_at: "2026-10-20" }, risk: { trigger: "DANGER_SIGN" } },
  ];
  const context = { asof: "2026-10-15", evaluatedChildren: rows, wardId: "ward_3" };
  const detail = {
    actions: [{ status: "OPEN", trigger: "DANGER_SIGN", created: "2026-10-16" }],
    illness: [{ type: "DIARRHOEA", start: "2026-10-16" }],
  };
  const empty = computeLocalImpactFeedback({ ...context, detailsMap: { wardChild: detail } });
  assert.deepEqual(empty.top_triggers, []);
  assert.deepEqual([empty.feedback_hi, empty.feedback_en], coaching.empty);
  assert.doesNotMatch(empty.feedback_en + empty.next_focus_en, /\b(rank|worst|outbreak)\b/i);

  for (const [reason, trigger] of [["STOCKOUT", "STOCKOUT"], ["FAMILY_ABSENT", "SILENT_DROPOFF"]]) {
    const result = computeLocalImpactFeedback({
      ...context, detailsMap: { wardChild: { ...detail, thr: [{ period: "2026-10", collected: false, miss_reason: reason }] } },
    });
    assert.deepEqual(result.top_triggers, [trigger]);
    assert.equal(result.next_focus_hi, coaching.focus[trigger].text[0]);
    assert.ok(result.citations.some((row) => row.topic === "ICDS_THR_ENTITLEMENT"));
  }
});

test("impact coaching connects completed work, early signals and an actionable next step", () => {
  const child = { child_id: "chd_1", ward_id: "ward_3" };
  const referralChild = { child_id: "chd_2", ward_id: "ward_3" };
  const result = computeLocalImpactFeedback({
    asof: "2026-10-15",
    stats: { children_followed: 54, flagged_early: 19, actions_closed: 5 },
    evaluatedChildren: [{ child, risk: { l1Class: "SAM", trigger: "SAM_WHZ" } }, { child: referralChild }],
    detailsMap: {
      chd_1: { actions: [{ status: "OPEN", trigger: "SAM_MUAC" }] },
      chd_2: { actions: [{ status: "OPEN", trigger: "NRC_REFERRAL" }] },
    },
  });
  assert.match(result.feedback_hi, /5 दर्ज फॉलो-अप.*19 बच्चों/);
  assert.doesNotMatch(result.feedback_en, /54/);
  assert.deepEqual(result.focus_signals, { SAM: 1, NRC_REFERRAL: 1 });
  assert.deepEqual(describeImpactFocus(result), ["1 बच्चे के रिकॉर्ड में गंभीर कुपोषण का संकेत है।",
    "Records flag severe malnutrition for 1 child."]);
  assert.match(result.next_focus_en, /Record the agreed date and who will follow up/);
  assert.equal(describeImpactFocus({ top_triggers: ["SAM"], focus_signals: {} }), null);
});

test("offline impact takes clinical wording only from a matching guidebook passage", () => {
  const options = {
    asof: "2026-10-15",
    evaluatedChildren: [{ child: { child_id: "chd_1" } }],
    detailsMap: { chd_1: { illness: [{ type: "DIARRHOEA", start: "2026-10-14" }] } },
  };
  const result = computeLocalImpactFeedback(options);
  assert.equal(result.citations[0].topic, "DIARRHOEA_MANAGEMENT");
  const excerpt = firstImpactSentence(result.citations[0].summary_en);
  assert.equal(result.next_focus_en, `${coaching.focus.DIARRHOEA.text[1]} ${excerpt}`);
  const ungrounded = computeLocalImpactFeedback({
    ...options, snippets: [{ chunk_id: "missing", topic: "DIARRHOEA_MANAGEMENT", summary_en: "Give 99 tablets." }],
  });
  assert.equal(ungrounded.next_focus_en, coaching.focus.DIARRHOEA.text[1]);
  assert.deepEqual(ungrounded.citations, []);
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
