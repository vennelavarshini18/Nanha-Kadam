import assert from "node:assert/strict";
import test from "node:test";
import { checkPracticeTranscript, getPracticeHint } from "../src/lib/abhyasCoach.js";
import { captureSoftPosition, detectVisitCoaching } from "../src/lib/geoHelper.js";

test("GPS coaching signals use two nearby-in-time fixes from one worker", () => {
  const first = { workerId: "w1", householdId: "h1", ts: 1000, lat: 26.8, lng: 80.9, pin: { lat: 26.8, lng: 80.9 } };
  const second = { ...first, householdId: "h2", ts: 61_000, lat: 26.9 };
  assert.equal(detectVisitCoaching(first, second), "FAST_TRAVEL");
  assert.equal(detectVisitCoaching(first, { ...second, workerId: "w2" }), null);
  assert.equal(detectVisitCoaching(first, { ...second, ts: 130_000 }), null);
  assert.equal(detectVisitCoaching(first, { ...second, lat: first.lat, pin: { lat: 26.802, lng: 80.9 } }), "REPEATED_FIX");
});

test("a stalled GPS permission request falls back to an unverified visit", async () => {
  const prior = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { geolocation: { getCurrentPosition() {} } },
  });
  try {
    const result = await captureSoftPosition({ household_id: "test", lat: 26.8, lng: 80.9 }, 5);
    assert.deepEqual(result, { dist_bucket: "UNVERIFIED", accuracy_m: null, gps_status: "UNVERIFIED" });
  } finally {
    if (prior) Object.defineProperty(globalThis, "navigator", prior);
    else delete globalThis.navigator;
  }
});

test("practice voice extraction accepts Hindi digits and exposes only structured feedback", () => {
  const result = checkPracticeTranscript("वजन ७.४ किलो लंबाई ७१ सेंटीमीटर");
  assert.deepEqual(result, {
    fields: { weight_kg: 7.4, len_ht_cm: 71, muac_cm: null },
    unclear_fields: ["muac_cm"],
  });
});

test("practice coach uses the matching curated citation and falls back for unknown cases", async () => {
  const hint = await getPracticeHint("ABHYAS_01_MEASURE");
  assert.equal(hint.grounded, true);
  assert.equal(hint.citations[0].chunk_id, "KB_08_WHO_LENGTH_VS_HEIGHT");
  assert.equal(await getPracticeHint("unknown"), null);
});
