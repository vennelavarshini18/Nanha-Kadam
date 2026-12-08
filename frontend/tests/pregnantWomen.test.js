import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { computePregnantTriage, SEED_PREGNANT_WOMEN } from "../src/lib/pregnantWomen.js";

test("pregnancy preview fixtures cover all three triage levels", () => {
  assert.deepEqual(
    new Set(SEED_PREGNANT_WOMEN.map((woman) => computePregnantTriage(woman).tier)),
    new Set(["RED", "YELLOW", "GREEN"]),
  );
});

test("both maternal previews are read-only and have no first-mother fallback", () => {
  const app = readFileSync(new URL("../src/App.jsx", import.meta.url), "utf8");
  assert.match(app, /<PregnantWomanDetail[^]*?\breadOnly\b/);
  assert.match(app, /<LactatingMotherDetail[^]*?\breadOnly\b/);
  assert.doesNotMatch(app, /lactatingMothers\[0\]/);
});
