import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  computeLactatingTriage,
  filterAndSortLactatingMothers,
  formatPostpartumAge,
  SEED_LACTATING_MOTHERS,
} from "../src/lib/lactatingMothers.js";

test("SEED_LACTATING_MOTHERS has at least 4 profiles covering Urgent, Watch, and Healthy", () => {
  assert.ok(SEED_LACTATING_MOTHERS.length >= 4);
  const statuses = new Set(SEED_LACTATING_MOTHERS.map((m) => computeLactatingTriage(m).status));
  assert.ok(statuses.has("Urgent"));
  assert.ok(statuses.has("Watch"));
  assert.ok(statuses.has("Healthy"));
});

test("formatPostpartumAge formats Day X postpartum (<42 days) and X mo postpartum (>=42 days)", () => {
  assert.equal(formatPostpartumAge(9), "Day 9 postpartum");
  assert.equal(formatPostpartumAge(41), "Day 41 postpartum");
  assert.equal(formatPostpartumAge(61), "2 mo postpartum");
  assert.equal(formatPostpartumAge(120), "4 mo postpartum");
});

test("computeLactatingTriage escalates to Urgent for danger signs, severe anemia, high BP <=6wks, or stopped EBF", () => {
  const baseHealthy = structuredClone(SEED_LACTATING_MOTHERS.find((m) => m.id === "lm-004"));
  assert.equal(computeLactatingTriage(baseHealthy).status, "Healthy");

  const withDanger = structuredClone(baseHealthy);
  withDanger.danger_signs.mastitis_breast_swelling = true;
  assert.equal(computeLactatingTriage(withDanger).status, "Urgent");
  assert.equal(computeLactatingTriage(withDanger).tier, "RED");

  const withSevereHb = structuredClone(baseHealthy);
  withSevereHb.hb_g_dl = 6.8;
  assert.equal(computeLactatingTriage(withSevereHb).status, "Urgent");

  const withHighBpEarly = structuredClone(baseHealthy);
  withHighBpEarly.postpartum_days = 14;
  withHighBpEarly.bp_systolic = 144;
  assert.equal(computeLactatingTriage(withHighBpEarly).status, "Urgent");

  const withStoppedEbf = structuredClone(baseHealthy);
  withStoppedEbf.ebf_status = "Stopped";
  assert.equal(computeLactatingTriage(withStoppedEbf).status, "Urgent");
});

test("computeLactatingTriage classifies Watch for moderate anemia, low MUAC, mixed feeding, or overdue PNC", () => {
  const baseHealthy = structuredClone(SEED_LACTATING_MOTHERS.find((m) => m.id === "lm-004"));

  const modAnemia = structuredClone(baseHealthy);
  modAnemia.hb_g_dl = 9.4;
  assert.equal(computeLactatingTriage(modAnemia).status, "Watch");
  assert.equal(computeLactatingTriage(modAnemia).tier, "YELLOW");

  const lowMuac = structuredClone(baseHealthy);
  lowMuac.maternal_muac_cm = 22.1;
  assert.equal(computeLactatingTriage(lowMuac).status, "Watch");

  const mixedEbf = structuredClone(baseHealthy);
  mixedEbf.ebf_status = "Mixed feeding";
  assert.equal(computeLactatingTriage(mixedEbf).status, "Watch");

  const overduePnc = structuredClone(baseHealthy);
  overduePnc.pnc_visits.day42 = { completed: false, date: null, overdue: true };
  assert.equal(computeLactatingTriage(overduePnc).status, "Watch");
});

test("filterAndSortLactatingMothers filters by tier and search query and sorts RED -> YELLOW -> GREEN", () => {
  const all = filterAndSortLactatingMothers(SEED_LACTATING_MOTHERS, "ALL", "");
  assert.equal(all.length, SEED_LACTATING_MOTHERS.length);
  assert.equal(all[0].triage.tier, "RED");
  assert.equal(all[all.length - 1].triage.tier, "GREEN");

  const urgentOnly = filterAndSortLactatingMothers(SEED_LACTATING_MOTHERS, "RED", "");
  assert.ok(urgentOnly.length >= 1);
  assert.ok(urgentOnly.every((x) => x.triage.status === "Urgent"));

  const watchOnly = filterAndSortLactatingMothers(SEED_LACTATING_MOTHERS, "YELLOW", "");
  assert.ok(watchOnly.length >= 1);
  assert.ok(watchOnly.every((x) => x.triage.status === "Watch"));

  const healthyOnly = filterAndSortLactatingMothers(SEED_LACTATING_MOTHERS, "GREEN", "");
  assert.ok(healthyOnly.length >= 1);
  assert.ok(healthyOnly.every((x) => x.triage.status === "Healthy"));

  const searchPooja = filterAndSortLactatingMothers(SEED_LACTATING_MOTHERS, "ALL", "pooja");
  assert.equal(searchPooja.length, 1);
  assert.equal(searchPooja[0].mother.id, "lm-002");
});

test("AwwHome, App, ChildTimeline, and LactatingMotherDetail wire all 6 sections and linked child/mother navigation", () => {
  const awwSrc = fs.readFileSync(path.resolve("src/components/AwwHome.jsx"), "utf8");
  const appSrc = fs.readFileSync(path.resolve("src/App.jsx"), "utf8");
  const childSrc = fs.readFileSync(path.resolve("src/components/ChildTimeline.jsx"), "utf8");
  const detailSrc = fs.readFileSync(path.resolve("src/components/LactatingMotherDetail.jsx"), "utf8");

  assert.match(awwSrc, /Search mother's name\.\.\./);
  assert.match(awwSrc, /onSelectLactatingMother/);
  assert.match(appSrc, /LACTATING_DETAIL/);
  assert.match(appSrc, /LactatingMotherDetail/);
  assert.match(childSrc, /Mother Profile:/);
  assert.match(detailSrc, /Linked Child:/);
  assert.match(detailSrc, /Maternal Health & Vitals/);
  assert.match(detailSrc, /Postnatal Care \(PNC\) Visits/);
  assert.match(detailSrc, /Breastfeeding & Infant Feeding Support/);
  assert.match(detailSrc, /Nutrition & Supplements/);
  assert.match(detailSrc, /Postpartum Danger Signs/);
});
