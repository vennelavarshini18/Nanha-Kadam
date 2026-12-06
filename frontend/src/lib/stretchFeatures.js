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
export const CURATED_LOCAL_FOODS = Object.freeze([
  {
    food_id: "FOOD_01_EBF",
    min_months: 0,
    max_months: 5.9,
    tags: ["EBF", "ENERGY", "PROTEIN", "IRON"],
    name_hi: "केवल माँ का दूध (8–10 बार दिन-रात)",
    name_en: "Exclusive Breastmilk Only (8–10x/day)",
    tip_hi: "6 माह से पहले पानी, शहद, घुट्टी या जानवर का दूध बिल्कुल न दें।",
    tip_en: "Do not give water, honey, ghutti, or animal milk before 6 months.",
    safety_note_hi: "चेतावनी (<6 माह): कोई ठोस आहार या पानी नहीं।",
    kb_snippet_id: "KB_15_IYCF_EBF",
  },
  {
    food_id: "FOOD_02_KMC",
    min_months: 0,
    max_months: 5.9,
    tags: ["EBF", "ENERGY"],
    name_hi: "माँ को पौष्टिक भोजन + कंगारू देखभाल",
    name_en: "Maternal Nutrition + Kangaroo Mother Care",
    tip_hi: "कम वजन शिशु को छाती से सटाकर गर्म रखें और बार-बार स्तनपान कराएं।",
    tip_en: "Keep skin-to-skin warmth and feed every 2 hours for LBW babies.",
    safety_note_hi: "शहद या बोतल से दूध न पिलाएं।",
    kb_snippet_id: "KB_03_SAM_0_6M",
  },
  {
    food_id: "FOOD_03_COLOSTRUM",
    min_months: 0,
    max_months: 5.9,
    tags: ["EBF", "IRON"],
    name_hi: "माँ का गाढ़ा दूध (अंतिम दूध सहित पूरा स्तनपान)",
    name_en: "Complete Breastfeed (Include Hindmilk)",
    tip_hi: "एक तरफ का दूध पूरा पिलाएं ताकि गाढ़ा ऊर्जा-युक्त दूध मिले।",
    tip_en: "Empty one breast fully per feed so baby gets calorie-rich hindmilk.",
    safety_note_hi: "6 माह तक केवल स्तनपान जारी रखें।",
    kb_snippet_id: "KB_15_IYCF_EBF",
  },
  {
    food_id: "FOOD_04_KHICHDI_GHEE",
    min_months: 6,
    max_months: 72,
    tags: ["ENERGY", "PROTEIN"],
    name_hi: "गाढ़ी दाल-चावल खिचड़ी + आधा चम्मच घी/तेल",
    name_en: "Thick Dal-Rice Khichdi + 1/2 tsp Ghee/Oil",
    tip_hi: "इतनी गाढ़ी बनाएं कि चम्मच से धीरे गिरे; पतला दाल-पानी न दें।",
    tip_en: "Mash thick so it stays on spoon; add oil/ghee for energy.",
    safety_note_hi: "<12 माह के बच्चे के भोजन में अलग से नमक/चीनी न मिलाएं।",
    kb_snippet_id: "KB_16_IYCF_COMP_FEED",
  },
  {
    food_id: "FOOD_05_DALIYA_SUJI",
    min_months: 6,
    max_months: 72,
    tags: ["ENERGY", "FLATLINE"],
    name_hi: "गाढ़ा दूध-दलिया या आटा-गुड़/तेल हलवा",
    name_en: "Thick Daliya / Roasted Wheat Halwa with Oil",
    tip_hi: "कटोरी से चम्मच द्वारा खिलाएं; <12 माह में नमक-चीनी कम रखें।",
    tip_en: "Feed small thick spoonfuls 3–5 times daily.",
    safety_note_hi: "1 साल से पहले शहद बिल्कुल न दें।",
    kb_snippet_id: "KB_16_IYCF_COMP_FEED",
  },
  {
    food_id: "FOOD_06_THR_HALWA",
    min_months: 6,
    max_months: 36,
    tags: ["ENERGY", "PROTEIN", "SILENT_DROPOFF", "FLATLINE"],
    name_hi: "आंगनवाड़ी THR प्रीमिक्स लड्डू / हलवा",
    name_en: "ICDS THR Premix Halwa (Child-Dedicated)",
    tip_hi: "बच्चे का THR अलग पकाकर पूरे परिवार में बांटे बिना उसे खिलाएं।",
    tip_en: "Cook ICDS Take-Home Ration separately just for the child.",
    safety_note_hi: "साफ कटोरी व उबले पानी से बनाएं।",
    kb_snippet_id: "KB_13_ICDS_THR_NORMS",
  },
  {
    food_id: "FOOD_07_BANANA_CURD",
    min_months: 6,
    max_months: 72,
    tags: ["ENERGY", "DIARRHOEA"],
    name_hi: "मसला हुआ पका केला या दही-चावल",
    name_en: "Mashed Ripe Banana or Curd-Rice",
    tip_hi: "दस्त या कमज़ोरी के दौरान नरम व आसानी से पचने वाला ऊर्जा आहार।",
    tip_en: "Gentle, potassium-rich recovery food during or after illness.",
    safety_note_hi: "दस्त होने पर ORS + 14 दिन जिंक जारी रखें।",
    kb_snippet_id: "KB_17_DIARRHOEA_ORS_ZINC",
  },
  {
    food_id: "FOOD_08_SPINACH_DAL",
    min_months: 6,
    max_months: 72,
    tags: ["IRON", "PROTEIN"],
    name_hi: "मसली हुई पालक/साग व मूंग दाल + नींबू बूंद",
    name_en: "Mashed Spinach Dal + Drop of Lemon",
    tip_hi: "विटामिन-C (नींबू/आंवला) की 2 बूंद लोहे के अवशोषण को बढ़ाती हैं।",
    tip_en: "Leafy greens with dal plus Vitamin-C boosts iron absorption.",
    safety_note_hi: "पत्ते अच्छी तरह धोकर व मसलकर खिलाएं।",
    kb_snippet_id: "KB_16_IYCF_COMP_FEED",
  },
  {
    food_id: "FOOD_09_PEANUT_CHANA",
    min_months: 9,
    max_months: 72,
    tags: ["PROTEIN", "ENERGY", "FLATLINE"],
    name_hi: "भुनी मूंगफली / सत्तू पाउडर खिचड़ी में मिलाकर",
    name_en: "Finely Ground Roasted Peanut / Sattu Powder",
    tip_hi: "साबुत दाने के बजाय बारीक पीसकर दलिया या खिचड़ी में मिलाएं।",
    tip_en: "Grind finely into powder (never whole nuts < 3 yrs) to avoid choking.",
    safety_note_hi: "साबुत मूंगफली 3 वर्ष से पहले न दें — केवल पीसकर मिलाएं।",
    kb_snippet_id: "KB_12_WHO_VELOCITY_FLATLINE",
  },
  {
    food_id: "FOOD_10_SEASONAL_PUMP",
    min_months: 6,
    max_months: 72,
    tags: ["IRON", "ENERGY"],
    name_hi: "उबला-मसला कद्दू / शकरकंद या अंडा (यदि खाएं)",
    name_en: "Mashed Pumpkin / Sweet Potato / Egg (if eaten)",
    tip_hi: "पीली-नारंगी सब्जियाँ विटामिन-A और रोग प्रतिरोधक क्षमता बढ़ाती हैं।",
    tip_en: "Vitamin-A rich mashed vegetables strengthen infection resistance.",
    safety_note_hi: "ताजा पका हुआ व ढका भोजन ही परोसें।",
    kb_snippet_id: "KB_16_IYCF_COMP_FEED",
  },
  {
    food_id: "FOOD_11_HCM_EXTRA",
    min_months: 36,
    max_months: 72,
    tags: ["ENERGY", "PROTEIN", "HCM_DROPOFF"],
    name_hi: "केंद्र का गर्म भोजन (HCM) + घर पर 1 अतिरिक्त कटोरी",
    name_en: "Centre Hot Cooked Meal + 1 Extra Home Bowl",
    tip_hi: "3–6 वर्ष के बच्चे को केंद्र के भोजन के साथ शाम को गुड़-चना/सत्तू दें।",
    tip_en: "Combine daily AWC Hot Cooked Meals with an evening roasted-gram snack.",
    safety_note_hi: "खाने से पहले साबुन से हाथ धुलवाएं।",
    kb_snippet_id: "KB_14_ICDS_HCM_NORMS",
  },
]);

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
  const reds = withPins.filter((x) => x.item.risk?.tier === "RED");
  const rest = withPins.filter((x) => x.item.risk?.tier !== "RED");

  const redOrdered = twoOptSegment(startPin, nearestOrder(startPin, reds));
  const restOrigin = redOrdered.length > 0 ? redOrdered[redOrdered.length - 1].pin : startPin;
  const restOrdered = twoOptSegment(restOrigin, nearestOrder(restOrigin, rest));

  const orderedPins = [...redOrdered, ...restOrdered];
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
  ];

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
