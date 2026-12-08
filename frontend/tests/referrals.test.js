import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { activeReferralForContext, canPrepareChildReferral, referralContext, selectReferralFacility } from "../src/lib/referrals.js";

const cases = [
  [{ tier: "GREEN" }, "ROUTINE_REVIEW", "PHC"],
  [{ tier: "YELLOW", trigger: "MISSED_VACCINE" }, "IMMUNISATION_REVIEW", "PHC"],
  [{ tier: "YELLOW", l1Class: "MAM" }, "GROWTH_REVIEW", "PHC"],
  [{ tier: "RED", l1Class: "MAM" }, "URGENT_ASSESSMENT", "PHC"],
  [{ tier: "YELLOW", trigger: "DANGER_SIGN" }, "URGENT_ASSESSMENT", "PHC"],
  [{ tier: "RED", l1Class: "SAM" }, "NRC_ASSESSMENT", "NRC"],
];

test("all five ward bundles support every referral context in Hindi and English", () => {
  for (let n = 1; n <= 5; n++) {
    const wardId = `ward_${n}`;
    const url = new URL(`../public/seeds/${wardId}.json`, import.meta.url);
    const { tables } = JSON.parse(readFileSync(url, "utf8"));
    assert.ok(tables.children.some(canPrepareChildReferral));
    for (const [risk, expectedCriteria, expectedType] of cases) {
      const context = referralContext(risk);
      assert.equal(context.criteria, expectedCriteria);
      assert.equal(context.type, expectedType);
      const facility = selectReferralFacility(tables.facility, wardId, context.type);
      assert.equal(facility?.type, expectedType, `Missing destination in ${wardId}`);
      for (const lang of ["hi", "en"]) {
        assert.ok(context[`title_${lang}`] && context[`reason_${lang}`] && context[`step_${lang}`]);
      }
      if (expectedType === "PHC") assert.doesNotMatch(JSON.stringify(context), /NRC/);
    }
  }
});

test("practice, deleted and migrated children are ineligible", () => {
  assert.ok(canPrepareChildReferral({ status: "ACTIVE" }));
  assert.equal(canPrepareChildReferral({ is_practice: true }), false);
  assert.equal(canPrepareChildReferral({ deleted_at: "2026-10-15" }), false);
  assert.equal(canPrepareChildReferral({ status: "MIGRATED_OUT" }), false);
});

test("a routine slip reuses its active slip and keeps previous NRC history separate", () => {
  const files = [
    { ref_id: "nrc", status: "SENT", facility_id: "fac_nrc_01", criteria: "SAM" },
    { ref_id: "reviewed", status: "COMPLETED", criteria: "ROUTINE_REVIEW", created: "2026-10-20" },
    { ref_id: "routine", status: "GENERATED", criteria: "ROUTINE_REVIEW", created: "2026-10-19" },
  ];
  assert.equal(activeReferralForContext(files, referralContext({ tier: "GREEN" }), []).ref_id, "routine");
  assert.equal(activeReferralForContext(files, referralContext({ l1Class: "SAM" }), []).ref_id, "nrc");
});
