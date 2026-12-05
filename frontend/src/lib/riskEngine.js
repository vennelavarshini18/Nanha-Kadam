import actionLibrary from "../../../content/action_library.json" with { type: "json" };
import whoLms from "./whoLms.json" with { type: "json" };

export const TIER_ORDER = { RED: 0, YELLOW: 1, GREEN: 2 };

export const TIER_LABEL_HI = {
  RED: "अति जोखिम (लाल)",
  YELLOW: "सतर्क (पीला)",
  GREEN: "सामान्य (हरा)",
};

export const LENGTH_TO_HEIGHT_AGE_DAYS = 731; // < 24 months: recumbent length; >= 24 months: standing height
export const LENGTH_HEIGHT_OFFSET_CM = 0.7;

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
 * Enforce <24m (731 days) = LENGTH, >=24m = HEIGHT with official WHO 0.7 cm conversion if swapped.
 */
export function normalizeLenHt(lenHtCm, ageDays, measType = null) {
  const expectedType = ageDays < LENGTH_TO_HEIGHT_AGE_DAYS ? "LENGTH" : "HEIGHT";
  if (!measType) {
    return { adjustedCm: Number(lenHtCm), expectedType, adjustmentAppliedCm: 0 };
  }
  const mt = String(measType).trim().toUpperCase();
  if (expectedType === "LENGTH" && mt === "HEIGHT") {
    return {
      adjustedCm: Number((lenHtCm + LENGTH_HEIGHT_OFFSET_CM).toFixed(2)),
      expectedType,
      adjustmentAppliedCm: LENGTH_HEIGHT_OFFSET_CM,
    };
  }
  if (expectedType === "HEIGHT" && mt === "LENGTH") {
    return {
      adjustedCm: Number((lenHtCm - LENGTH_HEIGHT_OFFSET_CM).toFixed(2)),
      expectedType,
      adjustmentAppliedCm: -LENGTH_HEIGHT_OFFSET_CM,
    };
  }
  return { adjustedCm: Number(lenHtCm), expectedType, adjustmentAppliedCm: 0 };
}

function interpolateLms(rows, targetIndex) {
  if (!rows || rows.length === 0) return null;
  if (targetIndex <= rows[0][0]) return rows[0];
  const last = rows[rows.length - 1];
  if (targetIndex >= last[0]) return last;

  let lo = 0;
  let hi = rows.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (rows[mid][0] === targetIndex) return rows[mid];
    if (rows[mid][0] < targetIndex) lo = mid + 1;
    else hi = mid - 1;
  }

  const r1 = rows[hi];
  const r2 = rows[lo];
  const span = r2[0] - r1[0];
  const frac = span > 0 ? (targetIndex - r1[0]) / span : 0;
  return [
    targetIndex,
    r1[1] + frac * (r2[1] - r1[1]),
    r1[2] + frac * (r2[2] - r1[2]),
    r1[3] + frac * (r2[3] - r1[3]),
  ];
}

/**
 * Exact WHO 2006 LMS z-score with restricted tail adjustment for |Z| > 3.
 */
export function lmsZscore(x, L, M, S) {
  const ratio = x / M;
  const smallL = Math.abs(L) < 1e-12;
  let z = smallL ? Math.log(ratio) / S : (Math.pow(ratio, L) - 1.0) / (L * S);

  if (z > 3.0) {
    const sd3pos = smallL ? M * Math.exp(3.0 * S) : M * Math.pow(1.0 + L * S * 3.0, 1.0 / L);
    const sd2pos = smallL ? M * Math.exp(2.0 * S) : M * Math.pow(1.0 + L * S * 2.0, 1.0 / L);
    z = 3.0 + (x - sd3pos) / (sd3pos - sd2pos);
  } else if (z < -3.0) {
    const sd3neg = smallL ? M * Math.exp(-3.0 * S) : M * Math.pow(1.0 + L * S * -3.0, 1.0 / L);
    const sd2neg = smallL ? M * Math.exp(-2.0 * S) : M * Math.pow(1.0 + L * S * -2.0, 1.0 / L);
    z = -3.0 + (x - sd3neg) / (sd2neg - sd3neg);
  }
  return z;
}

/**
 * Compute official WHO Weight-for-Length (<24m) or Weight-for-Height (>=24m) z-score.
 */
export function computeWhoWfhZ({ sex = "M", ageDays = 365, weightKg, lenHtCm, measType = null }) {
  if (!Number.isFinite(weightKg) || !Number.isFinite(lenHtCm) || weightKg <= 0 || lenHtCm <= 0) {
    return null;
  }
  const { adjustedCm, expectedType } = normalizeLenHt(lenHtCm, ageDays, measType);
  const sexSuffix = String(sex).trim().toUpperCase() === "F" ? "girls" : "boys";
  const tableName = `${expectedType === "LENGTH" ? "wfl" : "wfh"}_${sexSuffix}`;
  const rows = whoLms[tableName];
  if (!rows) return null;

  const [, L, M, S] = interpolateLms(rows, adjustedCm);
  return Number(lmsZscore(weightKg, L, M, S).toFixed(4));
}

/**
 * Computes WHO LMS WHZ using official tables (with fallback only if inputs are invalid).
 */
export function estimateApproxWfhZ(weightKg, lenHtCm, prevMeas, { sex = "M", ageDays = 365, measType = null } = {}) {
  const exact = computeWhoWfhZ({ sex, ageDays, weightKg, lenHtCm, measType });
  if (exact !== null) return Number(exact.toFixed(2));
  if (prevMeas && typeof prevMeas.z_wfh === "number") return prevMeas.z_wfh;
  return 0;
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
        ? "पैरों में सूजन पाई गई है — गंभीर कुपोषण संकेत।"
        : typeof muac === "number" && muac < 11.5
          ? `MUAC ${muac} सेमी (< 11.5 सेमी) — गंभीर तीव्र कुपोषण।`
          : `वजन-लंबाई मानक स्कोर (${zWfh}) -3 से नीचे है — गंभीर कुपोषण।`;
    } else if ((typeof muac === "number" && muac < 12.5) || (typeof zWfh === "number" && zWfh < -2.0)) {
      l1Class = "MAM";
      tier = "YELLOW";
      trigger = typeof muac === "number" && muac < 12.5 ? "MAM_MUAC" : "MAM_WHZ";
      reasonHi =
        typeof muac === "number" && muac < 12.5
          ? `MUAC ${muac} सेमी (11.5–12.5 सेमी) — मध्यम कुपोषण।`
          : `वजन-लंबाई मानक स्कोर (${zWfh}) -2 से नीचे है — मध्यम कुपोषण।`;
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
      reasonHi = "टीकाकरण समय से बकाया है।";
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
 * Local Hindi/Hinglish voice utterance parser (offline fallback for /voice/extract).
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
