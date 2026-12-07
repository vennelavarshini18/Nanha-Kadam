import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  filterAndSortHomeVisits,
  getHomeVisitCounts,
  normalizeTier,
} from "../src/lib/homeVisits.js";

const SAMPLE_ITEMS = [
  {
    child: { child_id: "chd_1", name: "Ananya Verma", name_hi: "अनन्या वर्मा" },
    risk: { tier: "RED", ageMode: "HOME_VISIT" },
  },
  {
    child: { child_id: "chd_2", name: "Myra Sharma", name_hi: "मायरा शर्मा" },
    risk: { tier: "YELLOW", ageMode: "HOME_VISIT" },
  },
  {
    child: { child_id: "chd_3", name: "Vivaan Joshi", name_hi: "विवान जोशी" },
    risk: { tier: "Green", ageMode: "HOME_VISIT" },
  },
  {
    child: { child_id: "chd_4", name: "Diya Nair", name_hi: "दीया नायर" },
    risk: { tier: "green", ageMode: "HOME_VISIT" },
  },
  {
    child: { child_id: "chd_5", name: "Kabir Singh", name_hi: "कबीर सिंह" },
    risk: { tier: "GREEN", ageMode: "CENTRE" },
  },
];

test("normalizeTier normalizes case/whitespace variants of Green, Yellow, Red", () => {
  assert.equal(normalizeTier("GREEN"), "GREEN");
  assert.equal(normalizeTier("Green"), "GREEN");
  assert.equal(normalizeTier("  green "), "GREEN");
  assert.equal(normalizeTier("yellow"), "YELLOW");
  assert.equal(normalizeTier("Red"), "RED");
  assert.equal(normalizeTier(null), "GREEN");
});

test("getHomeVisitCounts computes accurate counts including mixed-case Green items", () => {
  const homeOnly = filterAndSortHomeVisits(SAMPLE_ITEMS);
  assert.deepEqual(getHomeVisitCounts(homeOnly), {
    ALL: 4,
    RED: 1,
    YELLOW: 1,
    GREEN: 2,
  });
});

test("filterAndSortHomeVisits filters by GREEN and sorts RED -> YELLOW -> GREEN", () => {
  const allHome = filterAndSortHomeVisits(SAMPLE_ITEMS, { tierFilter: "ALL" });
  assert.deepEqual(
    allHome.map((i) => i.child.child_id),
    ["chd_1", "chd_2", "chd_3", "chd_4"],
  );

  const greenOnly = filterAndSortHomeVisits(SAMPLE_ITEMS, { tierFilter: "Green" });
  assert.deepEqual(
    greenOnly.map((i) => i.child.child_id),
    ["chd_3", "chd_4"],
  );

  const greenSearch = filterAndSortHomeVisits(SAMPLE_ITEMS, {
    tierFilter: "GREEN",
    searchQuery: "diya",
  });
  assert.deepEqual(
    greenSearch.map((i) => i.child.child_id),
    ["chd_4"],
  );
});

test("filterAndSortHomeVisits handles zero GREEN items cleanly", () => {
  const noGreen = SAMPLE_ITEMS.filter((i) => normalizeTier(i.risk.tier) !== "GREEN");
  assert.deepEqual(getHomeVisitCounts(noGreen), {
    ALL: 2,
    RED: 1,
    YELLOW: 1,
    GREEN: 0,
  });
  assert.deepEqual(filterAndSortHomeVisits(noGreen, { tierFilter: "GREEN" }), []);
});

test("GREEN semantic palette and AwwHome Home Visit filter wiring are present", () => {
  const primSrc = fs.readFileSync(path.resolve("src/ui/Primitives.jsx"), "utf8");
  assert.match(primSrc, /GREEN:\s*\{/);
  assert.match(primSrc, /data-tier=\{norm\}/);

  const awwSrc = fs.readFileSync(path.resolve("src/components/AwwHome.jsx"), "utf8");
  assert.match(awwSrc, /homeVisitFilter/);
  assert.match(awwSrc, /homeVisitCounts\.GREEN/);
  assert.match(awwSrc, /filteredHomeVisits/);
});
