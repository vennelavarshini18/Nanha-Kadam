import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { evaluateChildRisk } from "../src/lib/riskEngine.js";

const ASOF = "2026-10-15";

function filterSixCategories(maternalRows, evaluatedChildren) {
  const unified = [
    ...maternalRows.map((m) => ({
      id: m.id,
      beneficiary_type: "MATERNAL",
      category: m.category,
      tier: m.tier,
    })),
    ...evaluatedChildren.map(({ child, risk }) => ({
      id: child.child_id,
      beneficiary_type: "CHILD",
      sex: child.sex,
      ageMonths: risk.ageMonths,
      tier: risk.tier,
    })),
  ];

  const pregnant = unified.filter(
    (x) => x.beneficiary_type === "MATERNAL" && x.category === "PREGNANT_WOMAN",
  );
  const lactating = unified.filter(
    (x) => x.beneficiary_type === "MATERNAL" && x.category === "LACTATING_MOTHER",
  );
  const infant = unified.filter(
    (x) => x.beneficiary_type === "CHILD" && x.ageMonths < 6,
  );
  const toddler = unified.filter(
    (x) => x.beneficiary_type === "CHILD" && x.ageMonths >= 6 && x.ageMonths < 36,
  );
  const girls = unified.filter(
    (x) =>
      x.beneficiary_type === "CHILD" &&
      x.ageMonths >= 36 &&
      x.ageMonths <= 72 &&
      x.sex === "F",
  );
  const boys = unified.filter(
    (x) =>
      x.beneficiary_type === "CHILD" &&
      x.ageMonths >= 36 &&
      x.ageMonths <= 72 &&
      x.sex === "M",
  );

  return { pregnant, lactating, infant, toddler, girls, boys, unified };
}

test("All 5 wards have non-zero counts in all 6 mutually exclusive categories summing to total", () => {
  for (const w of [1, 2, 3, 4, 5]) {
    const bundle = JSON.parse(
      readFileSync(new URL(`../public/seeds/ward_${w}.json`, import.meta.url), "utf8"),
    );
    const t = bundle.tables;
    const hhMap = Object.fromEntries((t.households || []).map((h) => [h.household_id, h]));
    const mBy = {};
    for (const m of t.measurements || []) (mBy[m.child_id] ||= []).push(m);
    const thrBy = {};
    for (const tr of t.thr || []) (thrBy[tr.child_id] ||= []).push(tr);
    const illBy = {};
    for (const il of t.illness || []) (illBy[il.child_id] ||= []).push(il);
    const immBy = {};
    for (const im of t.immunisation || []) (immBy[im.child_id] ||= []).push(im);
    const attBy = {};
    for (const at of t.attendance || []) (attBy[at.child_id] ||= []).push(at);

    const evaluated = (t.children || [])
      .filter((c) => !c.is_practice && !c.deleted_at)
      .map((c) => ({
        child: c,
        risk: evaluateChildRisk({
          child: c,
          household: hhMap[c.household_id],
          measurements: mBy[c.child_id] || [],
          thr: thrBy[c.child_id] || [],
          illness: illBy[c.child_id] || [],
          immunisation: immBy[c.child_id] || [],
          attendance: attBy[c.child_id] || [],
          asof: ASOF,
        }),
      }));

    const mats = t.maternal_beneficiaries || [];
    const cats = filterSixCategories(mats, evaluated);

    assert.ok(cats.pregnant.length > 0, `ward_${w} pregnant empty`);
    assert.ok(cats.lactating.length > 0, `ward_${w} lactating empty`);
    assert.ok(cats.infant.length > 0, `ward_${w} infant 0-6m empty`);
    assert.ok(cats.toddler.length > 0, `ward_${w} toddler 6m-3y empty`);
    assert.ok(cats.girls.length > 0, `ward_${w} girls 3-6y empty`);
    assert.ok(cats.boys.length > 0, `ward_${w} boys 3-6y empty`);

    // Strictly mutually exclusive: no ID appears in more than 1 category
    const allIds = [
      ...cats.pregnant,
      ...cats.lactating,
      ...cats.infant,
      ...cats.toddler,
      ...cats.girls,
      ...cats.boys,
    ].map((x) => x.id);
    assert.equal(new Set(allIds).size, allIds.length, `ward_${w} has overlapping categories`);
    assert.equal(allIds.length, cats.unified.length, `ward_${w} sum != total`);
  }
});
