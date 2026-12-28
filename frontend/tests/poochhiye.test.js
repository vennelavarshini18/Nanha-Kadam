import assert from "node:assert/strict";
import test from "node:test";
import { db } from "../src/db/dexie.js";
import { askPoochhiye, searchOfflineKb } from "../src/lib/poochhiye.js";

const session = { scope: "AWW", userId: "usr_aww_3", wardId: "ward_3" };
const asof = "2026-10-15";
const localContext = {
  evaluatedChildren: [
    { child: { child_id: "chd_1", ward_id: "ward_3", name: "Vihaan Chauhan", name_hi: "विहान चौहान" }, risk: { tier: "YELLOW", l2Flags: ["FLATLINE"] } },
    { child: { child_id: "chd_2", ward_id: "ward_4", name_hi: "बिहान बर्मा" }, risk: { tier: "RED" } },
    { child: { child_id: "chd_3", ward_id: "ward_3", is_practice: true, name_hi: "बिहान बर्मा" }, risk: { tier: "RED" } },
    { child: { child_id: "chd_4", ward_id: "ward_3", enrolled_at: "2026-10-16" }, risk: { tier: "RED" } },
  ],
  detailsMap: { chd_1: { immunisation: [
    { status: "OVERDUE", due: "2026-10-01" }, { status: "OVERDUE", due: "2026-11-01" },
  ] } },
};

const query = { session, asof, localContext, readOnly: true };

function mockConnection(t, onLine = true) {
  const navigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { onLine } });
  t.after(() => {
    if (navigator) Object.defineProperty(globalThis, "navigator", navigator);
    else delete globalThis.navigator;
  });
  t.mock.method(db.meta, "get", async () => ({ value: { token: "demo-test-token", userId: session.userId } }));
}

const guideQuestion = "6 महीने पर क्या खिलाएं?";

for (const [name, fail] of [
  ["HTTP 503", () => new Response("Service unavailable", { status: 503 })],
  ["HTML response", () => new Response("<html>Starting</html>", { headers: { "Content-Type": "text/html" } })],
  ["blank JSON answer", () => Response.json({ mode: "DETERMINISTIC_KB", refused: false, grounded: true })],
]) {
  test(`${name} retries once and then uses the offline guidebook`, async (t) => {
    mockConnection(t);
    const fetch = t.mock.method(globalThis, "fetch", fail);
    const answer = await askPoochhiye({ ...query, readOnly: false, question: guideQuestion });
    assert.equal(fetch.mock.callCount(), 2);
    assert.equal(answer.mode, "OFFLINE_KB");
    assert.equal(answer.local, true);
    assert.ok(answer.answer_hi && answer.citations.length);
  });
}

test("a timeout aborts each attempt before using the local ward snapshot", async (t) => {
  mockConnection(t);
  const aborted = [];
  const fetch = t.mock.method(globalThis, "fetch", (_, { signal }) => new Promise((_, reject) => {
    signal.addEventListener("abort", () => {
      aborted.push(signal.aborted);
      reject(signal.reason);
    }, { once: true });
  }));
  const answer = await askPoochhiye({ ...query, readOnly: false, timeoutMs: 5, question: "How many children are in my ward?" });
  assert.equal(fetch.mock.callCount(), 2);
  assert.deepEqual(aborted, [true, true]);
  assert.equal(answer.local, true);
  assert.equal(answer.ward_facts.ward_snapshot.active_children, 1);
});

test("missing sources and ward facts are normalized before rendering", async (t) => {
  mockConnection(t);
  t.mock.method(globalThis, "fetch", () => Response.json({
    mode: "DETERMINISTIC_KB", answer_hi: "गाइडबुक का जवाब", answer_en: null,
    refused: false, grounded: true, ward_facts: null, citations: null, trace: null,
  }));
  const answer = await askPoochhiye({ ...query, readOnly: false, question: guideQuestion });
  assert.equal(answer.answer_en, "गाइडबुक का जवाब");
  assert.deepEqual(answer.ward_facts, {});
  assert.deepEqual(answer.citations, []);
  assert.deepEqual(answer.trace, []);
});

test("API access denial keeps the guidebook available and withholds cached ward records", async (t) => {
  mockConnection(t);
  const fetch = t.mock.method(globalThis, "fetch", () => new Response(null, { status: 403 }));
  const ward = await askPoochhiye({ ...query, readOnly: false, question: "How many children are in my ward?" });
  assert.equal(ward.refused, true);
  assert.deepEqual(ward.ward_facts, {});
  assert.equal(fetch.mock.callCount(), 1);
  const guide = await askPoochhiye({ ...query, readOnly: false, question: guideQuestion });
  assert.equal(guide.mode, "OFFLINE_KB");
});

test("offline mode reads the guidebook without fetching", async (t) => {
  mockConnection(t, false);
  t.mock.method(globalThis, "fetch", () => assert.fail("Offline must not fetch"));
  const answer = await askPoochhiye({ ...query, readOnly: false, question: guideQuestion });
  assert.equal(answer.mode, "OFFLINE_KB");
});

test("an unassigned worker can use the offline guidebook without reading cached ward data", async () => {
  const unassigned = { ...query, session: { ...session, wardId: null } };
  assert.equal((await askPoochhiye({ ...unassigned, question: guideQuestion })).mode, "OFFLINE_KB");
  const ward = await askPoochhiye({ ...unassigned, question: "How many children are in my ward?" });
  assert.equal(ward.refused, true);
  assert.deepEqual(ward.ward_facts, {});
});

test("Replay keeps named child lookup local and requires confirmation of a near match", async (t) => {
  t.mock.method(globalThis, "fetch", () => assert.fail("Replay must not fetch"));
  const candidate = await askPoochhiye({ ...query, question: "बिहान बर्मा को क्या परेशानी है" });
  assert.equal(candidate.mode, "CLARIFY_CHILD");
  assert.deepEqual(candidate.ward_facts.child_matches.map((row) => row.child_id), ["chd_1"]);
  const colloquial = await askPoochhiye({ ...query, question: "विहान वर्मा का क्या परेशानी है" });
  assert.equal(colloquial.mode, "CLARIFY_CHILD");
  assert.deepEqual(colloquial.ward_facts.child_matches, candidate.ward_facts.child_matches);
  const result = await askPoochhiye({ ...query, question: "विहान चौहान", childId: "chd_1" });
  assert.equal(result.mode, "CHILD_RECORD");
  assert.match(result.answer_hi, /विहान चौहान/);
  assert.match(result.answer_en, /growth stagnation/);
  assert.deepEqual(await askPoochhiye({ ...query, question: "विहान चौहान की क्या परेशानी है?" }), result);
  assert.equal((await askPoochhiye({ ...query, question: "What is wrong with Vihaan Chauhan?" })).mode, "CHILD_RECORD");
  assert.equal((await askPoochhiye({ ...query, question: "बिहान बर्मा", childId: "chd_2" })).refused, true);
});

test("Offline ward summaries exclude later, practice and other-ward data", async () => {
  const result = await askPoochhiye({ ...query, question: "Mere ward mein kitne bachche laal hain?" });
  assert.equal(result.mode, "WARD_FACTS");
  assert.equal(result.ward_facts.ward_snapshot.active_children, 1);
  assert.equal(result.ward_facts.ward_snapshot.tier_counts.RED, 0);
  const mixed = await askPoochhiye({ ...query, question: "Which children have overdue vaccines in my ward and what is the schedule at 10 months?" });
  assert.equal(mixed.mode, "WARD_KB");
  assert.equal(mixed.ward_facts.vaccine_illness.overdue_doses, 1);
  assert.equal(mixed.citations[0].chunk_id, "KB_20_UIP_UP_JE");
  assert.equal((await askPoochhiye({ ...query, question: "What is photosynthesis?" })).refused, true);
});

test("Hindi and Hinglish feeding questions find the age-appropriate guidebook entry", () => {
  for (const question of ["तीन महीने के बच्चे को क्या खिलाएँ?", "teen mahine ke bachche ko kya khilaye?", "व्हाट टू फीड एट 3 मंथ्स"]) {
    assert.equal(searchOfflineKb(question).citations[0].chunk_id, "KB_15_IYCF_EBF");
  }
});

test("Offline and Replay answer the requested weight count using one dated weight per child", async (t) => {
  t.mock.method(globalThis, "fetch", () => assert.fail("Replay must not fetch"));
  const row = (meas_id, date, weight_kg, extra = {}) => ({ meas_id, date, weight_kg, ...extra });
  const measurements = {
    chd_1: [
      row("old", "2026-10-10", 3),
      row("morning", asof, 7, { measured_at: `${asof}T09:00:00Z` }),
      row("afternoon", asof, 4.5, { measured_at: `${asof}T10:00:00Z` }),
      row("undated-time", asof, 7),
      row("future", "2026-10-17", 9),
    ],
    chd_2: [row("other-ward", asof, 3)],
    chd_3: [row("practice-child", asof, 3)],
    chd_4: [row("later-child", asof, 3)],
    chd_5: [row("boundary", asof, 5), row("practice", asof, 3, { is_practice: true }),
      row("deleted", asof, 3, { deleted_at: asof })],
  };
  const context = {
    evaluatedChildren: [...localContext.evaluatedChildren, ...["chd_5", "chd_6"].map((child_id) => ({
      child: { child_id, ward_id: "ward_3" },
    }))],
    detailsMap: Object.fromEntries(Object.entries(measurements).map(([childId, rows]) => [childId, { measurements: rows }])),
  };
  const ask = (question, opts) => askPoochhiye({ ...query, localContext: context, question, ...opts });
  for (const [question, comparison, threshold, matched] of [
    ["कितने बच्चों का वजन 5 किलो से कम है?", "lt", 5, 1],
    ["मेरे वार्ड में कितने बच्चों का वज़न ५ किलो या उससे कम है?", "lte", 5, 2],
    ["Mere ward mein kitne bachchon ka vajan paanch kilo se kam hai?", "lt", 5, 1],
    ["How many children in my ward weigh under 4.5kg?", "lt", 4.5, 0],
    ["How many children weigh at least 5000 grams?", "gte", 5, 1],
    ["How many children weigh more than 5 kg?", "gt", 5, 0],
  ]) {
    const result = await ask(question);
    assert.equal(result.mode, "WARD_FACTS", question);
    assert.deepEqual(result.trace, [{ tool: "weight_count", asof }]);
    assert.deepEqual(result.ward_facts, { weight_count: {
      comparison, threshold_kg: threshold, active_children: 3, measured_children: 2, matching_children: matched,
    } });
    assert.match(result.answer_en, /2 of 3/);
  }
  assert.match((await ask("How many children weigh under 5 kg?", { asof: "2026-09-01" })).answer_en, /None of the 3 active children/);
  for (const [transcript, corrected] of [
    ["कितने बच्चों का वजन 5 क से कम है", "कितने बच्चों का वजन 5 किलो से कम है"],
    ["कितने बच्चों का वजन ५ से कम है?", "कितने बच्चों का वजन 5 किलो से कम है"],
    ["How many children weigh under 5 k?", "how many children weigh under 5 kg"],
  ]) {
    const confirm = await ask(transcript);
    assert.equal(confirm.mode, "CLARIFY_WEIGHT");
    assert.equal(confirm.refused, false);
    assert.equal(confirm.grounded, false);
    assert.equal(confirm.suggested_question, corrected);
    assert.deepEqual(confirm.ward_facts, {});
    assert.deepEqual(confirm.trace, []);
    assert.equal((await ask(corrected)).ward_facts.weight_count.matching_children, 1);
  }
  for (const question of ["कितने बच्चों का वजन कम है?", "How many children are under 5kg and have overdue vaccines?",
    "How many children weigh under -5 kg?", "How many children weigh under .5 kg?", "How many children weigh under 5 pounds?",
    "How many children weigh under 5 k and have overdue vaccines?"]) {
    const result = await ask(question);
    assert.equal(result.refused, true, question);
    assert.match(result.answer_en, /Ask for a count with one weight limit/);
    assert.deepEqual(result.ward_facts, {});
    assert.equal(result.suggested_question, undefined);
  }
  assert.equal((await ask("कितने बच्चों की लंबाई 70 से कम है?")).refused, true);
  assert.equal((await ask("How many children are in my ward?")).ward_facts.ward_snapshot.active_children, 3);
});
