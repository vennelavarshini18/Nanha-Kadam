import assert from "node:assert/strict";
import test from "node:test";
import { buildRegistration, captureDoorstep } from "../src/lib/registration.js";
import { evaluateChildRisk } from "../src/lib/riskEngine.js";
import { hindiName, parseRegistrationVoice } from "../src/lib/registrationVoice.js";

const registrationId = "7e98b858-ff51-448a-b48e-f574456746d2";
const now = new Date("2026-12-08T20:00:00Z");
const draft = {
  name: "Aarav Sharma", gender: "F", dob: "2025-12-09", birthWeight: "2.6",
  mother: "Caregiver", verified: true, measuredDate: "2026-12-09", weight: "7.2", height: "73.2",
  muac: "11.2", oedema: false, vaccines: ["BCG"], illnesses: ["FEVER"], fix: null,
};
const make = (overrides = {}, existingHousehold = null) => buildRegistration({
  draft: { ...draft, ...overrides }, registrationId, now,
  wardId: "ward_3", userId: "usr_aww_3", existingHousehold,
});

test("registration saves the linked records and scores risk before upload", () => {
  const { records, queue } = make();
  assert.equal(queue.table, "child_onboarding");
  assert.equal(queue.client_uuid, queue.payload.registration_id);
  assert.equal(queue.payload.child.name_hi, "आरव शर्मा");
  assert.equal(records.households[0].household_id, records.children[0].household_id);
  assert.equal(records.immunisation[0].given, null);
  assert.equal(records.measurements[0].date, "2026-12-09");
  assert.equal(records.visits[0].gps_status, "GPS_UNAVAILABLE");
  const risk = evaluateChildRisk({
    child: records.children[0], household: records.households[0], measurements: records.measurements,
    illness: records.illness, immunisation: records.immunisation, asof: "2026-12-09",
  });
  assert.equal(risk.tier, "RED");
  assert.equal(risk.l1Class, "SAM");
});

test("registration excludes under-six-month MUAC and never queues raw coordinates on a linked visit", () => {
  const home = { household_id: "hh_existing", ward_id: "ward_3", lat: 25, lng: 83 };
  const { records, queue } = make({ dob: "2026-11-15", fix: { lat: 26, lon: 83, accuracy_m: 20 } }, home);
  assert.equal(records.measurements[0].muac_cm, null);
  assert.equal(records.households, undefined);
  assert.deepEqual(queue.payload.household, { household_id: home.household_id });
  assert.equal(queue.payload.measurement.geo_status, "OUT_OF_RANGE");
  assert.equal(queue.payload.measurement.visit_lat, undefined);
  assert.equal(records.visits[0].lat, undefined);
  assert.equal(make({ dob: "2023-11-01", height: "94" }).queue.payload.measurement.measurement_type, "STANDING");
});

test("household pin capture resolves when GPS is unavailable", async () => {
  assert.equal(await captureDoorstep(5), null);
});

test("registration dictation parses Hindi names, dates, phone numbers, choices and bounded measurements", () => {
  assert.equal(hindiName("रिया शर्मा"), "रिया शर्मा");
  assert.equal(hindiName("Mehal"), "मेहल");
  assert.equal(parseRegistrationVoice("name", "रिया शर्मा।"), "रिया शर्मा");
  assert.equal(parseRegistrationVoice("dob", "१२ जून दो हज़ार पच्चीस।"), "2025-06-12");
  assert.equal(parseRegistrationVoice("dob", "३१ फरवरी २०२५"), null);
  assert.equal(parseRegistrationVoice("phone", "नौ आठ सात छह पाँच चार तीन दो एक शून्य"), "9876543210");
  assert.equal(parseRegistrationVoice("water", "हैंडपंप"), "HAND_PUMP");
  assert.equal(parseRegistrationVoice("weight", "सात दशमलव चार किलो।", [1, 25]), "7.4");
  assert.equal(parseRegistrationVoice("height", "इकहत्तर सेंटीमीटर", [40, 130]), "71.0");
  assert.equal(parseRegistrationVoice("weight", "अस्सी किलो", [1, 25]), null);
  assert.equal(parseRegistrationVoice("oedema", "सूजन नहीं है"), "no");
  assert.equal(make({ captureMode: "VOICE" }).queue.payload.measurement.capture_mode, "VOICE");
});
