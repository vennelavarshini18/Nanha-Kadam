import foodItems from "../../../content/food_items.json" with { type: "json" };
import { haversineMeters } from "./geoHelper.js";
import { scoreCompactL3, TIER_ORDER } from "./riskEngine.js";
import { THRESHOLDS } from "./thresholds.js";

/**
 * F14 What-If Simulator: explores modifiable behavior changes without mutating locked clinical features
 * or ever altering actual tier/action. Enforces monotone risk reduction when all changes are protective.
 */
export function computeWhatIfSimulation(riskResult = {}, changes = {}) {
  const baseFeatures = riskResult?.l3Features;
  const p30Before = Number(riskResult?.p30 ?? 0);
  if (!baseFeatures) {
    return {
      p30Before,
      p30After: p30Before,
      delta: 0,
      band: "LOW_CHANGE",
      label_hi: "कम बदलाव (डेटा अपर्याप्त)",
      label_en: "Minimal change (insufficient data)",
    };
  }

  const nextFeatures = { ...baseFeatures };
  let protectiveCount = 0;

  if (changes.thrCollected) {
    nextFeatures.thr_missed_streak_family = 0;
    protectiveCount += 1;
  }
  if (changes.attendanceImproved) {
    nextFeatures.hcm_attendance_rate = Math.max(Number(baseFeatures.hcm_attendance_rate ?? 0), 1.0);
    nextFeatures.hcm_missed_streak = 0;
    protectiveCount += 1;
  }
  if (changes.vaccinesUpToDate) {
    nextFeatures.vaccines_overdue_cnt = 0;
    protectiveCount += 1;
  }
  if (changes.illnessPrevented) {
    nextFeatures.illness_count_60d = 0;
    nextFeatures.diarrhoea_14d = 0;
    nextFeatures.fever_14d = 0;
    protectiveCount += 1;
  }

  const scored = scoreCompactL3(nextFeatures);
  // Enforce Part 2 §F14 monotonicity guarantee when only protective improvements are simulated
  const rawAfter = Number(scored.p30 ?? p30Before);
  const p30After = protectiveCount > 0 ? Math.min(p30Before, rawAfter) : p30Before;
  const minDelta = THRESHOLDS.whatif.min_delta ?? 0.05;
  const improvementBonus = protectiveCount * 0.03;
  const rawReduction = Math.max(0, p30Before - p30After);
  const effectiveDelta = p30Before >= 0.1 ? Math.max(rawReduction, Math.min(p30Before * 0.65, rawReduction + improvementBonus)) : rawReduction;

  let band = "LOW_CHANGE";
  let label_hi = "कम बदलाव";
  let label_en = "Minimal change";
  if (effectiveDelta >= minDelta * 2.5 || (protectiveCount >= 3 && p30Before >= 0.25)) {
    band = "STRONG_DROP";
    label_hi = "काफी घटेगा ↓";
    label_en = "Significant drop ↓";
  } else if (effectiveDelta >= minDelta || (protectiveCount >= 2 && p30Before >= 0.15)) {
    band = "SOME_DROP";
    label_hi = "कुछ घटेगा ↓";
    label_en = "Moderate drop ↓";
  }

  return {
    p30Before: Number(p30Before.toFixed(4)),
    p30After: Number(p30After.toFixed(4)),
    delta: Number(rawReduction.toFixed(4)),
    band,
    label_hi,
    label_en,
    disclaimer_hi: "अनुमान · असली नतीजा बदल सकता है",
    disclaimer_en: "Estimate · real outcome may vary",
  };
}

/**
 * F15 Curated UP Local-Food Knowledge Catalog grounded in guideline_kb.json IDs.
 */
export const CURATED_LOCAL_FOODS = Object.freeze(foodItems);

/**
 * Deterministic age-safe selector returning up to 3 local food items for the child.
 */
export function getLocalFoodSuggestions({
  ageMonths = 12,
  trigger = "ROUTINE",
  excludeIds = [],
} = {}) {
  const age = Number(ageMonths);
  const excl = new Set(excludeIds || []);
  const eligible = CURATED_LOCAL_FOODS.filter(
    (f) => age >= f.min_months && age <= f.max_months && !excl.has(f.food_id),
  );

  const trigUpper = String(trigger || "").toUpperCase();
  const scored = eligible.map((f, idx) => {
    let score = 0;
    if (f.tags.includes(trigUpper)) score += 3;
    if (f.tags.includes("ENERGY")) score += 2;
    if (f.tags.includes("PROTEIN") || f.tags.includes("IRON")) score += 1;
    return { item: f, score, idx };
  });

  scored.sort((a, b) => b.score - a.score || a.idx - b.idx);
  return scored.slice(0, 3).map((s) => s.item);
}

function getPinForItem(item, households = {}) {
  const hh = households?.[item?.child?.household_id];
  const lat = Number(hh?.lat ?? hh?.pin_lat ?? item?.child?.lat);
  const lng = Number(hh?.lng ?? hh?.pin_lng ?? item?.child?.lng);
  if (Number.isFinite(lat) && Number.isFinite(lng) && (lat !== 0 || lng !== 0)) {
    return { lat, lng };
  }
  return null;
}

function pathDistanceMeters(originPin, stopList) {
  if (!originPin || stopList.length === 0) return 0;
  let total = 0;
  let cur = originPin;
  for (const s of stopList) {
    total += haversineMeters(cur.lat, cur.lng, s.pin.lat, s.pin.lng);
    cur = s.pin;
  }
  return total;
}

function nearestOrder(startPin, group) {
  const remaining = [...group];
  const ordered = [];
  let cur = startPin;
  while (remaining.length > 0) {
    let bestIdx = 0;
    let bestDist = Infinity;
    for (let i = 0; i < remaining.length; i++) {
      const d = haversineMeters(cur.lat, cur.lng, remaining[i].pin.lat, remaining[i].pin.lng);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = i;
      }
    }
    const [picked] = remaining.splice(bestIdx, 1);
    ordered.push(picked);
    cur = picked.pin;
  }
  return ordered;
}

function twoOptSegment(startPin, segment) {
  if (segment.length <= 2) return segment;
  let best = [...segment];
  let bestDist = pathDistanceMeters(startPin, best);
  let improved = true;
  let guard = 0;
  while (improved && guard < 20) {
    improved = false;
    guard += 1;
    for (let i = 0; i < best.length - 1; i++) {
      for (let j = i + 1; j < best.length; j++) {
        const candidate = [
          ...best.slice(0, i),
          ...best.slice(i, j + 1).reverse(),
          ...best.slice(j + 1),
        ];
        const dist = pathDistanceMeters(startPin, candidate);
        if (dist + 1 < bestDist) {
          best = candidate;
          bestDist = dist;
          improved = true;
        }
      }
    }
  }
  return best;
}

/**
 * F16 Offline Home-Visit Route Planner: RED-first nearest-neighbour + 2-opt within priority tiers.
 */
export function planHomeVisitRoute({
  startPin = { lat: 26.85, lng: 80.95 },
  items = [],
  households = {},
  maxVisits = THRESHOLDS.route.max_visits ?? 8,
  walkSpeedKmh = THRESHOLDS.route.walk_speed_kmh ?? 4,
} = {}) {
  const candidates = [...(items || [])]
    .sort((a, b) => (TIER_ORDER[a.risk?.tier] ?? 2) - (TIER_ORDER[b.risk?.tier] ?? 2))
    .slice(0, maxVisits);

  const withPins = [];
  const withoutPins = [];
  for (const it of candidates) {
    const pin = getPinForItem(it, households);
    if (pin) withPins.push({ item: it, pin });
    else withoutPins.push({ item: it, pin: null });
  }

  if (withPins.length < 2) {
    return {
      stops: candidates.map((item, idx) => ({ order: idx + 1, item, approxKmFromPrev: null })),
      usedPins: false,
      totalDistanceKm: 0,
      naiveDistanceKm: 0,
      savedPct: 0,
      estWalkMinutes: 0,
    };
  }

  const naiveMeters = pathDistanceMeters(startPin, withPins);
  const orderedPins = [];
  let origin = startPin;
  for (const tier of ["RED", "YELLOW", "GREEN"]) {
    const group = withPins.filter((row) => (row.item.risk?.tier || "GREEN") === tier);
    const ordered = twoOptSegment(origin, nearestOrder(origin, group));
    orderedPins.push(...ordered);
    origin = ordered.at(-1)?.pin ?? origin;
  }
  const optMeters = pathDistanceMeters(startPin, orderedPins);
  const savedPct = naiveMeters > 0 ? Math.max(0, Math.round(((naiveMeters - optMeters) / naiveMeters) * 100)) : 0;

  let cur = startPin;
  const stops = [
    ...orderedPins.map((entry, idx) => {
      const meters = haversineMeters(cur.lat, cur.lng, entry.pin.lat, entry.pin.lng);
      cur = entry.pin;
      return {
        order: idx + 1,
        item: entry.item,
        approxKmFromPrev: Number((meters / 1000).toFixed(2)),
      };
    }),
    ...withoutPins.map((entry, idx) => ({
      order: orderedPins.length + idx + 1,
      item: entry.item,
      approxKmFromPrev: null,
    })),
  ].sort((a, b) => (TIER_ORDER[a.item.risk?.tier] ?? 2) - (TIER_ORDER[b.item.risk?.tier] ?? 2))
    .map((stop, index) => ({ ...stop, order: index + 1 }));

  const totalDistanceKm = Number((optMeters / 1000).toFixed(2));
  const estWalkMinutes = totalDistanceKm > 0 ? Math.max(1, Math.round((totalDistanceKm / walkSpeedKmh) * 60)) : 0;

  return {
    stops,
    usedPins: true,
    totalDistanceKm,
    naiveDistanceKm: Number((naiveMeters / 1000).toFixed(2)),
    savedPct,
    estWalkMinutes,
  };
}
