import actionLibrary from "../../../content/action_library.json";

export const TIER_ORDER = { RED: 0, YELLOW: 1, GREEN: 2 };

export const TIER_LABEL_HI = {
  RED: "अति जोखिम (लाल)",
  YELLOW: "सतर्क (पीला)",
  GREEN: "सामान्य (हरा)",
};

export function ageDaysFromDob(dob, asof = "2026-10-15") {
  if (!dob) return 0;
  const d1 = new Date(`${dob}T00:00:00Z`);
  const d2 = new Date(`${asof}T00:00:00Z`);
  return Math.max(0, Math.round((d2 - d1) / (1000 * 60 * 60 * 24)));
}

export function ageMonthsFromDob(dob, asof = "2026-10-15") {
  return Number((ageDaysFromDob(dob, asof) / 30.4375).toFixed(1));
}

export function getAgeBand(ageMonths) {
  if (ageMonths < 6) return "0_6M";
  if (ageMonths < 24) return "6_24M";
  if (ageMonths < 36) return "24_36M";
  return "36_72M";
}

export function getAgeMode(ageMonths) {
  return ageMonths < 36 ? "HOME_VISIT" : "CENTRE";
}

/**
 * Simple approximate WHZ fallback when a new offline measurement hasn't been
 * scored by the server LMS tables yet. Keeps L1 safety rules functional offline.
 */
export function estimateApproxWfhZ(weightKg, lenHtCm, prevMeas) {
  if (prevMeas && typeof prevMeas.z_wfh === "number" && prevMeas.weight_kg > 0) {
    const expectedGainRatio = weightKg / prevMeas.weight_kg;
    const approx = prevMeas.z_wfh + (expectedGainRatio - 1) * 4.5;
    return Number(Math.max(-5, Math.min(4, approx)).toFixed(2));
  }
  // Rough median reference fallback for 6–60m
  const expectedKg = Math.max(2.5, (lenHtCm - 45) * 0.22 + 2.6);
  const sd = Math.max(0.6, expectedKg * 0.11);
  return Number(Math.max(-5, Math.min(4, (weightKg - expectedKg) / sd)).toFixed(2));
}

/**
 * Data-Quality Guardian: checks range and delta plausibility before saving.
 */
export function validateMeasurementPlausibility(
  { weight_kg, len_ht_cm, muac_cm },
  prevMeas,
  ageMonths,
) {
  const warnings = [];
  const errors = [];

  if (!Number.isFinite(weight_kg) || weight_kg < 1.0 || weight_kg > 35.0) {
    errors.push("वजन 1.0 से 35.0 किग्रा के बीच होना चाहिए।");
  }
  if (!Number.isFinite(len_ht_cm) || len_ht_cm < 40.0 || len_ht_cm > 130.0) {
    errors.push("लंबाई/ऊंचाई 40.0 से 130.0 सेमी के बीच होनी चाहिए।");
  }
  if (ageMonths >= 6 && muac_cm !== null && muac_cm !== undefined && muac_cm !== "") {
    if (!Number.isFinite(muac_cm) || muac_cm < 7.0 || muac_cm > 25.0) {
      errors.push("MUAC 7.0 से 25.0 सेमी के बीच होना चाहिए।");
    }
  }

  if (prevMeas) {
    if (Number.isFinite(len_ht_cm) && typeof prevMeas.len_ht_cm === "number") {
      if (len_ht_cm < prevMeas.len_ht_cm - 0.5) {
        warnings.push(
          `पिछली लंबाई (${prevMeas.len_ht_cm} सेमी) से कम दर्ज हुई है (${len_ht_cm} सेमी)। क्या आपने सही नापा?`,
        );
      }
    }
    if (Number.isFinite(weight_kg) && typeof prevMeas.weight_kg === "number") {
      const diff = weight_kg - prevMeas.weight_kg;
      if (diff > 2.0) {
        warnings.push(
          `एक चक्र में वजन ${diff.toFixed(1)} किग्रा बढ़ा है (${prevMeas.weight_kg} → ${weight_kg} किग्रा)। क्या आपने सही नापा?`,
        );
      } else if (diff < -1.5) {
        warnings.push(
          `वजन अचानक ${Math.abs(diff).toFixed(1)} किग्रा घटा है। कृपया दोबारा जांचें।`,
        );
      }
    }
  }

  return { errors, warnings };
}

function selectAction(ageBand, tier, trigger) {
  const exact = actionLibrary.find(
    (a) => a.active && a.age_band === ageBand && a.tier === tier && a.trigger === trigger,
  );
  if (exact) return exact;

  const sameTierBand = actionLibrary.find(
    (a) => a.active && a.age_band === ageBand && a.tier === tier,
  );
  if (sameTierBand) return sameTierBand;

  const sameTier = actionLibrary.find((a) => a.active && a.tier === tier);
  if (sameTier) return sameTier;

  return {
    action_code: `ACT_${ageBand}_${tier}`,
    action_title_hi:
      tier === "RED"
        ? "तुरंत एनआरसी रेफर करें"
        : tier === "YELLOW"
          ? "गृह भेंट और परामर्श करें"
          : "नियमित निगरानी जारी रखें",
    action_detail_hi: "बच्चे की नियमित वृद्धि निगरानी और पोषण परामर्श जारी रखें।",
  };
}

/**
 * Layered Authority offline evaluator:
 * L1 (WHO/MUAC/Oedema safety floor) -> L2 (Flatline, Silent Drop-off, HCM Drop-off).
 * L2 can only raise a child's tier, never lower it below L1.
 */
export function evaluateChildRisk({
  child,
  measurements = [],
  thr = [],
  illness = [],
  immunisation = [],
  attendance = [],
  asof = "2026-10-15",
}) {
  const sortedMeas = [...measurements].sort((a, b) =>
    String(b.measured_at || b.date || "").localeCompare(String(a.measured_at || a.date || "")),
  );
  const latest = sortedMeas[0] || null;
  const prev = sortedMeas[1] || null;

  const ageMonths = latest?.age_months ?? ageMonthsFromDob(child.dob, asof);
  const ageBand = getAgeBand(ageMonths);

  // L1 Safety Floor
  let l1Class = "NORMAL";
  let tier = "GREEN";
  let trigger = "ROUTINE";
  let reasonHi = "वजन और वृद्धि सामान्य दायरे में हैं।";

  if (latest) {
    const muac = latest.muac_cm;
    const zWfh = latest.z_wfh;
    const oedema = Boolean(latest.oedema);

    if (oedema || (typeof muac === "number" && muac < 11.5) || (typeof zWfh === "number" && zWfh < -3.0)) {
      l1Class = "SAM";
      tier = "RED";
      trigger = oedema ? "SAM_OEDEMA" : typeof muac === "number" && muac < 11.5 ? "SAM_MUAC" : "SAM_WHZ";
      reasonHi = oedema
        ? "पैरों में सूजन (ओडीमा) पाई गई है — गंभीर कुपोषण (SAM) संकेत।"
        : typeof muac === "number" && muac < 11.5
          ? `MUAC ${muac} सेमी (< 11.5 सेमी) — गंभीर तीव्र कुपोषण (SAM)।`
          : `वजन-लंबाई z-score (${zWfh}) -3 से नीचे है — गंभीर कुपोषण (SAM)।`;
    } else if ((typeof muac === "number" && muac < 12.5) || (typeof zWfh === "number" && zWfh < -2.0)) {
      l1Class = "MAM";
      tier = "YELLOW";
      trigger = typeof muac === "number" && muac < 12.5 ? "MAM_MUAC" : "MAM_WHZ";
      reasonHi =
        typeof muac === "number" && muac < 12.5
          ? `MUAC ${muac} सेमी (11.5–12.5 सेमी) — मध्यम कुपोषण (MAM)।`
          : `वजन-लंबाई z-score (${zWfh}) -2 से नीचे है — मध्यम कुपोषण (MAM)।`;
    }
  }

  // L2 Drift Rules (can only raise GREEN -> YELLOW)
  const l2Flags = [];
  if (ageMonths < 24 && latest && prev) {
    const deltaWt = Number((latest.weight_kg - prev.weight_kg).toFixed(2));
    if (deltaWt <= 0.1) {
      l2Flags.push("FLATLINE");
    }
  }

  // Stockout THR misses are excluded from family drop-off
  const familyThrMisses = thr.filter(
    (t) => t.collected === false && t.miss_reason && t.miss_reason !== "STOCKOUT",
  );
  const recentIllness = illness.length > 0;
  const overdueVacc = immunisation.some((im) => im.status === "OVERDUE");
  if (familyThrMisses.length >= 1 && (recentIllness || overdueVacc)) {
    l2Flags.push("SILENT_DROPOFF");
  }
  if (overdueVacc) {
    l2Flags.push("MISSED_VACCINE");
  }

  if (ageMonths >= 36) {
    const recentAtt = [...attendance]
      .sort((a, b) => String(b.date).localeCompare(String(a.date)))
      .slice(0, 10);
    const absentCount = recentAtt.filter((a) => a.present === false).length;
    if (absentCount >= 4) {
      l2Flags.push("HCM_DROPOFF");
    }
  }

  if (tier === "GREEN" && l2Flags.length > 0) {
    tier = "YELLOW";
    if (l2Flags.includes("FLATLINE")) {
      trigger = "FLATLINE";
      reasonHi = `पिछले दो मापों में वजन नहीं बढ़ा (${prev.weight_kg} → ${latest.weight_kg} किग्रा)।`;
    } else if (l2Flags.includes("SILENT_DROPOFF")) {
      trigger = "SILENT_DROPOFF";
      reasonHi = "परिवार ने पोषाहार (THR) नहीं लिया और हाल में बीमारी/टीका छूटा है।";
    } else if (l2Flags.includes("HCM_DROPOFF")) {
      trigger = "HCM_DROPOFF";
      reasonHi = "बच्चा केंद्र से लगातार 4+ दिन अनुपस्थित रहा है (गर्म भोजन छूटा)।";
    } else if (l2Flags.includes("MISSED_VACCINE")) {
      trigger = "MISSED_VACCINE";
      reasonHi = "टीकाकरण समय से बकाया (Overdue) है।";
    }
  }

  const action = selectAction(ageBand, tier, trigger);

  return {
    ageMonths,
    ageBand,
    ageMode: getAgeMode(ageMonths),
    latestMeas: latest,
    prevMeas: prev,
    l1Class,
    l2Flags,
    tier,
    trigger,
    reasonHi,
    action,
  };
}

/**
 * Local Hindi/Hinglish voice utterance parser (offline fallback for Gemini /voice/extract).
 */
export function parseHindiVoiceUtterance(transcript = "") {
  const text = String(transcript).trim();
  const weightMatch = text.match(/(?:वजन|vajan|weight|wt)\s*[:\-]?\s*(\d+(?:\.\d+)?)/i) ||
    text.match(/(\d+(?:\.\d+)?)\s*(?:किलो|किग्रा|kg|kilo)/i);
  const heightMatch = text.match(/(?:लंबाई|ऊंचाई|कद|lambai|height|ht)\s*[:\-]?\s*(\d+(?:\.\d+)?)/i);
  const muacMatch = text.match(/(?:muac|एमयूएसी|बाँह|बाह)\s*[:\-]?\s*(\d+(?:\.\d+)?)/i);

  const symptoms = [];
  if (/बुखार|bukhar|fever/i.test(text)) symptoms.push("FEVER");
  if (/दस्त|dast|diarrhoea|loose/i.test(text)) symptoms.push("DIARRHOEA");
  if (/खांसी|khansi|cough/i.test(text)) symptoms.push("COUGH");
  if (/उल्टी|ulti|vomit/i.test(text)) symptoms.push("VOMITING");

  const oedema = /सूजन|sujan|oedema|edema/i.test(text) ? true : false;

  return {
    weight_kg: weightMatch ? Number(weightMatch[1]) : null,
    len_ht_cm: heightMatch ? Number(heightMatch[1]) : null,
    muac_cm: muacMatch ? Number(muacMatch[1]) : null,
    oedema,
    symptoms,
    notes_hi: text,
  };
}
