import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  CATEGORY_LABELS,
  getOriginLabel,
  popNavSnapshot,
  pushNavSnapshot,
} from "../src/lib/navigation.js";

test("getOriginLabel returns exact category labels in EN and HI", () => {
  for (const [key, names] of Object.entries(CATEGORY_LABELS)) {
    const label = getOriginLabel({
      view: { screen: "HOME" },
      awwTab: "ALL",
      awwHomeState: { selectedCategory: key, allFilter: "YELLOW", searchQuery: "sunita" },
    });
    assert.equal(label.en, `Back to ${names.en}`);
    assert.equal(label.hi, `${names.hi} पर वापस`);
  }
});

test("getOriginLabel returns exact top-level tab labels (Today, Home Visits, Centre, Practice)", () => {
  assert.deepEqual(
    getOriginLabel({ view: { screen: "HOME" }, awwTab: "QUEUE" }),
    { en: "Back to Today", hi: "आज पर वापस" },
  );
  assert.deepEqual(
    getOriginLabel({ view: { screen: "HOME" }, awwTab: "HOME_VISIT" }),
    { en: "Back to Home Visits", hi: "गृह भेंट पर वापस" },
  );
  assert.deepEqual(
    getOriginLabel({ view: { screen: "HOME" }, awwTab: "CENTRE" }),
    { en: "Back to Centre", hi: "केंद्र पर वापस" },
  );
  assert.deepEqual(
    getOriginLabel({ view: { screen: "HOME" }, awwTab: "ABHYAS" }),
    { en: "Back to Practice", hi: "अभ्यास पर वापस" },
  );
});

test("getOriginLabel handles cross-linked profiles (Mother <-> Child)", () => {
  const fromMother = getOriginLabel({
    view: { screen: "LACTATING_DETAIL", motherId: "lm-001" },
    subjectNameEn: "Meera Devi",
    subjectNameHi: "मीरा देवी",
  });
  assert.deepEqual(fromMother, {
    en: "Back to Meera Devi",
    hi: "मीरा देवी पर वापस",
  });

  const fromChild = getOriginLabel({
    view: { screen: "DETAIL", childId: "c-001" },
    subjectNameEn: "Aarav",
    subjectNameHi: "आरव",
  });
  assert.deepEqual(fromChild, {
    en: "Back to Aarav",
    hi: "आरव पर वापस",
  });
});

test("pushNavSnapshot and popNavSnapshot preserve category, filter, and search state", () => {
  let stack = [];
  const originState = {
    view: { screen: "HOME", childId: null },
    awwTab: "ALL",
    awwHomeState: {
      selectedCategory: "pregnant",
      allFilter: "RED",
      homeVisitFilter: "ALL",
      searchQuery: "Sunita",
    },
  };
  stack = pushNavSnapshot(stack, originState);
  assert.equal(stack.length, 1);

  const { previous, nextStack } = popNavSnapshot(stack);
  assert.equal(nextStack.length, 0);
  assert.equal(previous.awwTab, "ALL");
  assert.equal(previous.awwHomeState.selectedCategory, "pregnant");
  assert.equal(previous.awwHomeState.allFilter, "RED");
  assert.equal(previous.awwHomeState.searchQuery, "Sunita");
});

test("All detail components wire backLabel and App.jsx uses navigateBack", () => {
  const appSrc = fs.readFileSync(path.resolve("src/App.jsx"), "utf8");
  assert.match(appSrc, /navigateBack/);
  assert.match(appSrc, /awwHomeState/);
  assert.match(appSrc, /navStack/);

  for (const file of [
    "PregnantWomanDetail.jsx",
    "LactatingMotherDetail.jsx",
    "ChildTimeline.jsx",
    "MaternalProfile.jsx",
    "ActionDetail.jsx",
    "ReferralSlip.jsx",
    "VhsndBatchView.jsx",
    "MeasurementForm.jsx",
  ]) {
    const src = fs.readFileSync(path.resolve("src/components", file), "utf8");
    assert.match(src, /backLabel/, `${file} should accept backLabel`);
  }
});
