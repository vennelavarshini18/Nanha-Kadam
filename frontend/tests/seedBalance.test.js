import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { filterAndSortHomeVisits, getHomeVisitCounts } from "../src/lib/homeVisits.js";
import { canPrepareChildReferral, referralContext, selectReferralFacility } from "../src/lib/referrals.js";
import { evaluateChildRisk } from "../src/lib/riskEngine.js";

const SEEDS_DIR = path.resolve("public/seeds");
const ASOF = "2026-10-15";

function evaluateBundle(fileName) {
  const t = JSON.parse(fs.readFileSync(path.join(SEEDS_DIR, fileName), "utf8")).tables;
  const groupBy = (arr) => {
    const map = {};
    for (const row of arr || []) {
      if (!map[row.child_id]) map[row.child_id] = [];
      map[row.child_id].push(row);
    }
    return map;
  };

  const hhMap = Object.fromEntries((t.households || []).map((h) => [h.household_id, h]));
  const mBy = groupBy(t.measurements);
  const thrBy = groupBy(t.thr);
  const illBy = groupBy(t.illness);
  const immBy = groupBy(t.immunisation);
  const attBy = groupBy(t.attendance);

  const counts = { GREEN: 0, YELLOW: 0, RED: 0 };
  const evaluated = [];
  const childIds = new Set();

  for (const c of t.children) {
    assert.equal(childIds.has(c.child_id), false, `Duplicate child_id ${c.child_id} in ${fileName}`);
    childIds.add(c.child_id);
    assert.ok(hhMap[c.household_id], `Missing household ${c.household_id} for ${c.child_id}`);

    const risk = evaluateChildRisk({
      child: c,
      household: hhMap[c.household_id],
      measurements: mBy[c.child_id] || [],
      thr: thrBy[c.child_id] || [],
      illness: illBy[c.child_id] || [],
      immunisation: immBy[c.child_id] || [],
      attendance: attBy[c.child_id] || [],
      asof: ASOF,
    });
    counts[risk.tier] = (counts[risk.tier] || 0) + 1;
    evaluated.push({ child: c, risk });
  }

  return { t, counts, evaluated };
}

test("Ward seed distributions include children held in recovery", () => {
  for (const f of ["ward_1.json", "ward_2.json", "ward_3.json", "ward_4.json", "ward_5.json"]) {
    const { counts } = evaluateBundle(f);
    assert.ok(counts.GREEN > 0, `${f} must have GREEN items`);
    if (f === "ward_5.json") {
      assert.deepEqual(counts, { GREEN: 12, YELLOW: 14, RED: 13 });
      continue;
    }
    assert.equal(counts.GREEN, counts.YELLOW, `${f} GREEN (${counts.GREEN}) != YELLOW (${counts.YELLOW})`);
    assert.equal(counts.YELLOW, counts.RED, `${f} YELLOW (${counts.YELLOW}) != RED (${counts.RED})`);
  }
});

test("every eligible child in the five ward bundles has a referral slip and destination", () => {
  for (let number = 1; number <= 5; number += 1) {
    const wardId = `ward_${number}`;
    const { t, evaluated } = evaluateBundle(`${wardId}.json`);
    const eligible = evaluated.filter(({ child }) => canPrepareChildReferral(child));
    assert.deepEqual(new Set(eligible.map(({ risk }) => risk.tier)), new Set(["GREEN", "YELLOW", "RED"]));

    for (const { child, risk } of eligible) {
      const context = referralContext(risk);
      const facility = selectReferralFacility(t.facility, child.ward_id, context.type);
      assert.equal(child.ward_id, wardId);
      assert.ok(context.title_en && context.title_hi, `Missing slip title for ${child.child_id}`);
      assert.equal(facility?.type, risk.l1Class === "SAM" ? "NRC" : "PHC", child.child_id);
      assert.ok(!facility.ward_id || facility.ward_id === wardId, child.child_id);
    }
  }
});

test("The supervisor seed includes recovery holds and supports Home Visit filtering", () => {
  const { counts, evaluated } = evaluateBundle("supervisor_sector.json");
  assert.deepEqual(counts, { GREEN: 70, YELLOW: 72, RED: 71 });

  const homeVisits = filterAndSortHomeVisits(evaluated, { tierFilter: "ALL" });
  const hvCounts = getHomeVisitCounts(homeVisits);
  assert.ok(hvCounts.GREEN > 0);
  assert.ok(hvCounts.YELLOW > 0);
  assert.ok(hvCounts.RED > 0);
  assert.equal(
    filterAndSortHomeVisits(homeVisits, { tierFilter: "GREEN" }).length,
    hvCounts.GREEN,
  );
});
