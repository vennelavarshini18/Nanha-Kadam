import assert from "node:assert/strict";
import test from "node:test";
import { buildVisitBriefing, formatBriefingForSpeech } from "../src/lib/visitBriefing.js";
import { createSpeechToggleController } from "../src/lib/speechToggle.js";

const child = { child_id: "child", name: "Aarav", name_hi: "आरव" };
const risk = { tier: "YELLOW", trigger: "FLATLINE", l2Flags: ["FLATLINE", "SILENT_DROPOFF"] };
const older = { meas_id: "older", child_id: "child", date: "2026-11-08", weight_kg: 6.3 };
const latest = { ...older, meas_id: "latest", date: "2026-12-08", weight_kg: 6.4 };
const asof = "2026-12-08";
const assignment = {
  event_id: "assign", child_id: "child", due: "2026-10-18", task: "Recheck ration collection and weight",
};
const report = {
  ...assignment, event_id: "report", updated_at: "2026-10-10T07:00:00Z", note: "Ration card seen",
};

test("the rich briefing uses the two clean readings, actual risk flags, the assignment, and the report note", () => {
  const extra = [
    { ...latest, meas_id: "dq", weight_kg: 9, dq_flagged: true },
    { ...latest, meas_id: "deleted", deleted_at: asof },
    { ...latest, meas_id: "other", child_id: "different" },
    { ...latest, meas_id: "future", date: "2026-12-09" },
  ];
  const briefing = buildVisitBriefing(child, [older, ...extra, latest], risk, [
    { REPORTED: { ...report, task: "Old task" }, CONFIRMED: report },
    { REPORTED: report, ASSIGNED: assignment },
  ], { asof });
  assert.match(briefing.displayText, /Aarav is on Watch.*ration pickups were missed/);
  assert.match(briefing.displayText, /8 December 2026, weight was 6.4 kg, up from 6.3 kg on 8 November 2026/);
  assert.match(briefing.displayText, /assigned follow-up reads, “Recheck ration collection and weight”, overdue since 18 October 2026/);
  assert.match(briefing.displayText, /The visit note says, “Ration card seen”\. Today, confirm/);
  assert.deepEqual(briefing.sources, [
    { id: "risk:FLATLINE", label: "Risk Flag · Flatline" },
    { id: "risk:SILENT_DROPOFF", label: "Risk Flag · Missed ration pickup" },
    { id: "measurement:latest", label: "Measurement · 8 Dec 2026" },
    { id: "measurement:older", label: "Measurement · 8 Nov 2026" },
    { id: "followup:assign", label: "Follow-up · Due 18 Oct 2026" },
    { id: "note:report", label: "Visit note · 10 Oct 2026" },
  ]);
  assert.match(briefing.speechText, /6.4 kilograms, up from 6.3 kilograms/);
  assert.doesNotMatch(briefing.speechText, /\d{4}-\d{2}-\d{2}|Old task/);
  assert.ok(briefing.speechText.split(/\s+/).length >= 55 && briefing.speechText.split(/\s+/).length <= 75);
});

test("the Hindi briefing keeps the recorded note, expands decimals, and names months naturally", () => {
  const briefing = buildVisitBriefing(child, [older, latest], risk, [{
    REPORTED: { ...report, note: "राशन कार्ड देखा" },
    ASSIGNED: { ...assignment, task: "राशन और वजन जाँचें" },
  }], { asof, lang: "hi" });
  assert.match(briefing.speechText, /आरव के लिए नज़र रखें/);
  assert.match(briefing.speechText, /8 दिसंबर 2026 को वजन 6 दशमलव 4 किलो/);
  // The Hindi October spelling can vary by ICU version.
  assert.match(briefing.speechText, /18 अक्[टत]ूबर 2026 से लंबित/);
  assert.match(briefing.speechText, /राशन कार्ड देखा/);
  assert.match(briefing.sources[2].label, /माप · 8 दिस/);
  assert.doesNotMatch(briefing.speechText, /\d{4}-\d{2}-\d{2}/);
  const wordCount = briefing.speechText.split(/\s+/).length;
  assert.ok(wordCount >= 55 && wordCount <= 75, `Hindi briefing had ${wordCount} words`);
});

test("a sparse history omits missing records, and two same-day readings keep their time order", () => {
  assert.deepEqual(buildVisitBriefing(child, [], { tier: "GREEN" }, [], { asof }),
    { displayText: "", speechText: "", sources: [] });
  const sameDay = { ...latest, meas_id: "second", measured_at: "2026-12-08T14:00:00Z", weight_kg: 6.4 };
  const first = { ...latest, measured_at: "2026-12-08T09:00:00Z", weight_kg: 6.4 };
  assert.match(buildVisitBriefing(child, [first, sameDay], null, [], { asof }).displayText,
    /unchanged from 6.4 kg earlier that day/);
  assert.match(buildVisitBriefing(child, [latest, sameDay], null, [], { asof }).displayText,
    /Two readings on 8 December 2026 show 6.4 kg and 6.4 kg/);
  assert.match(buildVisitBriefing(child, [latest], null, [{ REPORTED: { ...report, due: asof } }], { asof }).displayText,
    /due 8 December 2026/);
});

test("speech converts dates and abbreviations inside free text and plays at the briefing rate", () => {
  const input = "2026-12-08: WHZ -1.4, THR and MUAC 12.5 cm. Weight 1 kg.";
  assert.equal(formatBriefingForSpeech(input),
    "8 December 2026: weight for height z score minus 1.4, take home ration and upper arm circumference 12.5 centimetres. Weight 1 kilogram.");
  assert.equal(formatBriefingForSpeech(input, "hi"),
    "8 दिसंबर 2026: लंबाई के हिसाब से वजन का मानक स्कोर ऋण 1 दशमलव 4, घर ले जाने वाला राशन and बाँह का घेरा 12 दशमलव 5 सेंटीमीटर. Weight 1 किलो.");
  let utterance;
  let cancelled = 0;
  const player = createSpeechToggleController({
    getSpeechSynthesis: () => ({ speak: (value) => { utterance = value; }, cancel: () => { cancelled += 1; } }),
    createUtterance: (text) => ({ text }),
  });
  const text = formatBriefingForSpeech(input, "hi");
  const voice = { lang: "hi-IN", localService: true };
  player.toggle("visit-briefing", text, { lang: voice.lang, rate: 0.92, voice });
  assert.equal(player.getActiveId(), "visit-briefing");
  assert.equal(utterance.rate, 0.92);
  assert.equal(utterance.voice, voice);
  assert.doesNotMatch(utterance.text, /\d{4}-\d{2}-\d{2}/);
  player.toggle("visit-briefing", text);
  assert.equal(player.getActiveId(), null);
  assert.equal(cancelled, 2);
});
