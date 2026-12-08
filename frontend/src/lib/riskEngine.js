import integrityRules from "../../../config/data_integrity.json" with { type: "json" };
import actionLibrary from "../../../content/action_library.json" with { type: "json" };
import attendanceRationRules from "../../../config/attendance_ration_rules.json" with { type: "json" };
import reasonTemplates from "../../../content/reason_templates.json" with { type: "json" };
import voiceFindings from "../../../content/voice_findings.json" with { type: "json" };
import compactModel from "../../../ml/compact_model.json" with { type: "json" };
import { isFeatureEnabled } from "./features.js";
import {
  computeKalmanForecast,
  conformalInterval,
  evaluateKalmanGrowth,
} from "./kalmanGrowth.js";
import { THRESHOLDS } from "./thresholds.js";
import { applyRecoveryHysteresis, recoveryDay, recoveryDaysBetween, usableRecoveryRecord } from "./recoveryHysteresis.js";
import { evaluateChildSchedule, isVaccinesEnabled } from "./vaccines.js";
import whoLms from "./whoLms.json" with { type: "json" };

export { applyRecoveryHysteresis };

export function sliceIsoDate(value) {
  if (!value) return null;
  const s = String(value).trim().slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
}

export const TIER_ORDER = { RED: 0, YELLOW: 1, GREEN: 2 };
const TIER_RANK = { GREEN: 0, YELLOW: 1, RED: 2 };

export const TIER_LABEL_HI = {
  RED: "अति जोखिम (लाल)",
  YELLOW: "सतर्क (पीला)",
  GREEN: "सामान्य (हरा)",
};

export const LENGTH_TO_HEIGHT_AGE_DAYS = 731; // < 24 months: recumbent length; >= 24 months: standing height
export const LENGTH_HEIGHT_OFFSET_CM = 0.7;

const REASON_MAP = Object.fromEntries(
  (reasonTemplates || []).map((r) => [r.feature, r.reason_hi]),
);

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

function getWeightReference({ sex = "M", ageDays = 365, lenHtCm, measType = null }) {
  if (!Number.isFinite(lenHtCm) || lenHtCm <= 0) return null;
  const { adjustedCm, expectedType } = normalizeLenHt(lenHtCm, ageDays, measType);
  const sexSuffix = String(sex).trim().toUpperCase() === "F" ? "girls" : "boys";
  const tableName = `${expectedType === "LENGTH" ? "wfl" : "wfh"}_${sexSuffix}`;
  const rows = whoLms[tableName];
  if (!rows) return null;
  return {
    lms: interpolateLms(rows, adjustedCm),
    withinReference: adjustedCm >= rows[0][0] && adjustedCm <= rows.at(-1)[0],
  };
}

/**
 * Compute official WHO Weight-for-Length (<24m) or Weight-for-Height (>=24m) z-score.
 */
export function computeWhoWfhZ({ weightKg, ...measurement }) {
  const reference = getWeightReference(measurement);
  if (!reference || !Number.isFinite(weightKg) || weightKg <= 0) return null;
  const [, L, M, S] = reference.lms;
  return Number(lmsZscore(weightKg, L, M, S).toFixed(4));
}

/** Convert a z-score back to kilograms at the entered length or height. */
export function computeWhoWeightAtZ(z, measurement) {
  const reference = getWeightReference(measurement);
  if (!reference?.withinReference || !Number.isFinite(z)) return null;
  const [, L, M, S] = reference.lms;
  const weightAt = (score) => Math.abs(L) < 1e-12
    ? M * Math.exp(score * S)
    : M * Math.pow(1 + L * S * score, 1 / L);

  // Invert the same linear tail extension used by lmsZscore.
  const bound = Math.max(-3, Math.min(3, z));
  const weight = weightAt(bound);
  const kg = bound === z ? weight : weight + (z - bound) * Math.abs(weight - weightAt(Math.sign(bound) * 2));
  return Number.isFinite(kg) && kg > 0 ? kg : null;
}
export function estimateApproxWfhZ(
  weightKg,
  lenHtCm,
  prevMeas,
  { sex = "M", ageDays = 365, measType = null } = {},
) {
  const exact = computeWhoWfhZ({ sex, ageDays, weightKg, lenHtCm, measType });
  if (exact !== null) return Number(exact.toFixed(2));
  if (prevMeas && typeof prevMeas.z_wfh === "number") return prevMeas.z_wfh;
  return 0;
}

function sigmoid(x) {
  if (x >= 30) return 1;
  if (x <= -30) return 0;
  return 1 / (1 + Math.exp(-x));
}

function scoreLogistic(subModel, featureMap) {
  let logit = subModel.intercept || 0;
  const contributions = [];
  for (const [col, weight] of Object.entries(subModel.weights || {})) {
    const rawVal = featureMap[col];
    const medianVal = subModel.impute_medians?.[col] ?? 0;
    const val = rawVal !== null && rawVal !== undefined && Number.isFinite(Number(rawVal))
      ? Number(rawVal)
      : medianVal;
    const delta = weight * (val - medianVal);
    logit += weight * val;
    if (delta > 0.05 && REASON_MAP[col]) {
      contributions.push({ feature: col, contribution: Number(delta.toFixed(3)), reason_hi: REASON_MAP[col] });
    }
  }
  contributions.sort((a, b) => b.contribution - a.contribution);
  return {
    prob: Number(sigmoid(logit).toFixed(4)),
    topReasons: contributions.slice(0, 3),
  };
}

export function getConformalQuantiles() {
  const c = compactModel.conformal || {};
  return {
    q30: c.q_30d ?? c.q30 ?? 0.08,
    q60: c.q_60d ?? c.q60 ?? 0.09,
  };
}

/**
 * On-device Compact L3 early-risk scorer using ml/compact_model.json.
 */
export function scoreCompactL3(featureMap = {}) {
  const m30 = scoreLogistic(compactModel.model_30d, featureMap);
  const m60 = scoreLogistic(compactModel.model_60d, featureMap);
  const { q30, q60 } = getConformalQuantiles();
  return {
    p30: m30.prob,
    p60: m60.prob,
    p30Interval: conformalInterval(m30.prob, q30),
    p60Interval: conformalInterval(m60.prob, q60),
    topReasons: m30.topReasons.length > 0 ? m30.topReasons : m60.topReasons,
  };
}

/**
 * Layered Authority tier merge: L1 is the safety floor; L2 and L3 can only escalate.
 */
export function mergeLayeredTier(l1Class, l2Flags = [], p30 = 0, p60 = 0) {
  const floor = l1Class === "SAM" ? "RED" : l1Class === "MAM" ? "YELLOW" : "GREEN";
  let tier = floor;
  const raise = (candidate) => {
    if (TIER_RANK[candidate] > TIER_RANK[tier]) tier = candidate;
  };

  if (l2Flags.includes("FLATLINE") || l2Flags.includes("SILENT_DROPOFF") || l2Flags.includes("HCM_DROPOFF") || l2Flags.includes("MISSED_VACCINE")) {
    raise("YELLOW");
  }

  const th = compactModel.thresholds || { p30_yellow: 0.2, p30_red: 0.55, p60_yellow: 0.25, p60_red: 0.6 };
  if (p30 >= th.p30_red || p60 >= th.p60_red) {
    raise("RED");
  } else if (p30 >= th.p30_yellow || p60 >= th.p60_yellow) {
    raise("YELLOW");
  }

  // DANGER_SIGN raises by one level only (GREEN -> YELLOW, YELLOW -> RED)
  if (l2Flags.includes("DANGER_SIGN")) {
    if (tier === "GREEN") tier = "YELLOW";
    else if (tier === "YELLOW") tier = "RED";
  }

  return tier;
}

/**
 * Recency-weighted linear trajectory forecast (informational only; never changes tier).
 * Mirrors backend/app/services/forecast.py::compute_z_forecast.
 */
export function computeTrajectoryForecast(measurements = [], asof = "2026-10-15") {
  if (!isFeatureEnabled("forecast", true)) return null;
  const fCfg = THRESHOLDS.forecast;
  const asofMs = Date.parse(`${String(asof).slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(asofMs)) return null;

  const pts = (measurements || [])
    .filter(
      (m) =>
        !m.deleted_at &&
        !m.dq_flagged &&
        typeof m.z_wfh === "number" &&
        Number.isFinite(m.z_wfh),
    )
    .map((m) => {
      const dtStr = String(m.date || m.measured_at || "").slice(0, 10);
      const ms = Date.parse(`${dtStr}T00:00:00Z`);
      const daysDiff = (ms - asofMs) / 86400000;
      return { ms, daysFromAsof: daysDiff, z: m.z_wfh };
    })
    .filter((p) => Number.isFinite(p.ms) && p.daysFromAsof <= 0 && -p.daysFromAsof <= fCfg.lookback_days)
    .sort((a, b) => a.ms - b.ms);

  if (pts.length < fCfg.min_points) return null;
  const spanDays = pts[pts.length - 1].daysFromAsof - pts[0].daysFromAsof;
  if (spanDays < fCfg.min_span_days) return null;

  const weights = pts.map((p) => Math.pow(0.5, -p.daysFromAsof / fCfg.half_life_days));
  const wSum = weights.reduce((acc, w) => acc + w, 0);
  if (wSum <= 0) return null;

  const tBar = pts.reduce((acc, p, i) => acc + weights[i] * p.daysFromAsof, 0) / wSum;
  const zBar = pts.reduce((acc, p, i) => acc + weights[i] * p.z, 0) / wSum;
  const sTt = pts.reduce((acc, p, i) => acc + weights[i] * Math.pow(p.daysFromAsof - tBar, 2), 0);
  if (sTt <= 1e-12) return null;

  const slope =
    pts.reduce((acc, p, i) => acc + weights[i] * (p.daysFromAsof - tBar) * (p.z - zBar), 0) / sTt;
  const intercept = zBar - slope * tBar;

  if (slope >= -(fCfg.z_noise_floor / 28)) return null;

  let target = null;
  let thresholdZ = -2.0;
  if (intercept > -2.0) {
    target = "MAM";
    thresholdZ = -2.0;
  } else if (intercept > -3.0) {
    target = "SAM";
    thresholdZ = -3.0;
  } else {
    return null;
  }

  const weeksMid = (thresholdZ - intercept) / (slope * 7);
  if (weeksMid <= 0 || weeksMid > fCfg.max_weeks) return null;

  const rss = pts.reduce(
    (acc, p, i) => acc + weights[i] * Math.pow(p.z - (intercept + slope * p.daysFromAsof), 2),
    0,
  );
  const dof = Math.max(1, pts.length - 2);
  const seSlope = Math.sqrt(Math.max(0, rss / dof / sTt));
  const slopeSteep = Math.min(-1e-6, slope - seSlope);
  const weeksLoRaw = (thresholdZ - intercept) / (slopeSteep * 7);
  const slopeGentle = slope + seSlope;
  const weeksHiRaw =
    slopeGentle < -1e-6 ? (thresholdZ - intercept) / (slopeGentle * 7) : weeksMid * 1.35;

  const weeksLow = Math.max(1, Math.min(fCfg.max_weeks, Math.floor(weeksLoRaw)));
  const weeksHigh = Math.max(weeksLow, Math.min(fCfg.max_weeks, Math.ceil(weeksHiRaw)));
  return { target, weeksLow, weeksHigh, nPoints: pts.length };
}

/**
 * Forecast weeks until crossing MAM threshold (z_wfh = -2.0) from recent 3-4 points.
 */
export function forecastWeeksToMam(measurements = []) {
  const pts = [...measurements]
    .filter((m) => typeof m.z_wfh === "number" && Number.isFinite(m.z_wfh))
    .sort((a, b) =>
      String(a.date || a.measured_at || "").localeCompare(String(b.date || b.measured_at || "")),
    )
    .slice(-4);

  if (pts.length < 3) return null;
  const latestZ = pts[pts.length - 1].z_wfh;
  if (latestZ <= -2.0) return 0;

  const first = pts[0];
  const last = pts[pts.length - 1];
  const t0 = Date.parse(first.measured_at || `${first.date}T00:00:00Z`);
  const t1 = Date.parse(last.measured_at || `${last.date}T00:00:00Z`);
  const weeksElapsed = (t1 - t0) / (7 * 86400000);
  if (!Number.isFinite(weeksElapsed) || weeksElapsed <= 1) return null;

  const slopePerWeek = (last.z_wfh - first.z_wfh) / weeksElapsed;
  if (slopePerWeek >= -0.02) return null;

  const weeksToCross = (latestZ - -2.0) / Math.abs(slopePerWeek);
  if (weeksToCross > 24) return null;
  return Math.max(1, Math.round(weeksToCross));
}

/**
 * Data-Quality Guardian: checks range and delta plausibility before saving.
 */
export function validateMeasurementPlausibility(
  { weight_kg, len_ht_cm, muac_cm, muac_band = null },
  prevMeas,
  ageMonths,
  lang = "hi",
) {
  const warnings = [];
  const errors = [];
  const isEn = lang === "en";

  if (!Number.isFinite(weight_kg) || weight_kg < 1.0 || weight_kg > 35.0) {
    errors.push(
      isEn
        ? "Weight must be between 1.0 and 35.0 kg."
        : "वजन 1.0 से 35.0 किग्रा के बीच होना चाहिए।",
    );
  }
  if (!Number.isFinite(len_ht_cm) || len_ht_cm < 40.0 || len_ht_cm > 130.0) {
    errors.push(
      isEn
        ? "Length/height must be between 40.0 and 130.0 cm."
        : "लंबाई/ऊंचाई 40.0 से 130.0 सेमी के बीच होनी चाहिए।",
    );
  }
  if (ageMonths >= 6 && muac_cm !== null && muac_cm !== undefined && muac_cm !== "") {
    if (!Number.isFinite(muac_cm) || muac_cm < 7.0 || muac_cm > 25.0) {
      errors.push(
        isEn
          ? "MUAC must be between 7.0 and 25.0 cm."
          : "MUAC 7.0 से 25.0 सेमी के बीच होना चाहिए।",
      );
    } else if (muac_band) {
      const expectedBand = muac_cm < 11.5 ? "RED" : muac_cm < 12.5 ? "YELLOW" : "GREEN";
      const bandRank = { RED: 0, YELLOW: 1, GREEN: 2 };
      const diff = Math.abs((bandRank[muac_band] ?? 2) - (bandRank[expectedBand] ?? 2));
      if (diff >= 2) {
        errors.push(
          isEn
            ? `MUAC measurement (${muac_cm} cm) severely conflicts with selected band (${muac_band}). Please re-check.`
            : `MUAC माप (${muac_cm} सेमी) और रंग पट्टी (${muac_band}) में बड़ा अंतर है — सही मान दर्ज करें।`,
        );
      } else if (diff === 1) {
        warnings.push(
          isEn
            ? `MUAC measurement (${muac_cm} cm) conflicts with selected band (${muac_band}). Please re-check.`
            : `MUAC माप (${muac_cm} सेमी) और रंग पट्टी (${muac_band}) मेल नहीं खाते — कृपया दोबारा जांचें।`,
        );
      }
    }
  } else if (ageMonths >= 6 && (muac_cm === null || muac_cm === undefined || muac_cm === "") && muac_band === "RED") {
    warnings.push(
      isEn
        ? "RED MUAC band selected — please re-measure to confirm."
        : "MUAC लाल पट्टी दर्ज हुई है — फिर से नापें? क्या आपने सही नापा?",
    );
  }

  if (prevMeas) {
    if (Number.isFinite(len_ht_cm) && typeof prevMeas.len_ht_cm === "number") {
      if (len_ht_cm < prevMeas.len_ht_cm - 0.5) {
        warnings.push(
          isEn
            ? `Recorded length (${len_ht_cm} cm) is less than previous (${prevMeas.len_ht_cm} cm). Did you measure correctly?`
            : `पिछली लंबाई (${prevMeas.len_ht_cm} सेमी) से कम दर्ज हुई है (${len_ht_cm} सेमी)। क्या आपने सही नापा?`,
        );
      }
    }
    if (Number.isFinite(weight_kg) && typeof prevMeas.weight_kg === "number") {
      const diff = weight_kg - prevMeas.weight_kg;
      if (diff > 2.0) {
        warnings.push(
          isEn
            ? `Weight increased by ${diff.toFixed(1)} kg in one cycle (${prevMeas.weight_kg} → ${weight_kg} kg). Did you measure correctly?`
            : `एक चक्र में वजन ${diff.toFixed(1)} किग्रा बढ़ा है (${prevMeas.weight_kg} → ${weight_kg} किग्रा)। क्या आपने सही नापा?`,
        );
      } else if (diff < -1.5) {
        warnings.push(
          isEn
            ? `Weight dropped suddenly by ${Math.abs(diff).toFixed(1)} kg. Please re-check.`
            : `वजन अचानक ${Math.abs(diff).toFixed(1)} किग्रा घटा है। कृपया दोबारा जांचें।`,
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
 * L1 (WHO/MUAC/Oedema safety floor) -> L2 (Flatline, Silent Drop-off, HCM Drop-off) -> L3 (Compact Logistic).
 * L2 and L3 can only raise a child's tier, never lower it below L1.
 */
function riskSnapshot({
  child,
  household = null,
  measurements = [],
  thr = [],
  illness = [],
  immunisation = [],
  attendance = [],
  centreDays = [],
  asof = "2026-10-15",
  includeForecast = true,
}) {
  const asofStr = sliceIsoDate(asof) || "2026-10-15";
  const asofMonth = asofStr.slice(0, 7);

  const sortedMeas = [...measurements]
    .filter((m) => {
      if (m.deleted_at) return false;
      const dt = sliceIsoDate(m.date || m.measured_at);
      return !dt || dt <= asofStr;
    })
    .sort((a, b) =>
      String(b.date || b.measured_at || "").slice(0, 10).localeCompare(String(a.date || a.measured_at || "").slice(0, 10))
      || String(b.measured_at || "").localeCompare(String(a.measured_at || ""))
      || String(b.meas_id || "").localeCompare(String(a.meas_id || "")),
    );
  const latest = sortedMeas[0] || null;
  const prev = sortedMeas[1] || null;
  const prev2 = sortedMeas[2] || null;

  const ageDays = latest?.age_days ?? ageDaysFromDob(child.dob, asofStr);
  const ageMonths =
    latest?.age_months ??
    (typeof latest?.age_days === "number"
      ? Number((latest.age_days / 30.4375).toFixed(1))
      : ageMonthsFromDob(child.dob, asofStr));
  const ageBand = getAgeBand(ageMonths);

  // L1 Safety Floor
  let l1Class = "NORMAL";
  let trigger = "ROUTINE";
  let reasonHi = "वजन और वृद्धि सामान्य दायरे में हैं।";
  let reasonEn = "Weight and growth are within normal range.";

  if (latest) {
    const muac = ageMonths >= 6 ? latest.muac_cm : null;
    const muacBand =
      isFeatureEnabled("muac_band", false) && (muac === null || muac === undefined) && ageMonths >= 6
        ? latest.muac_band
        : null;
    const zWfh = latest.z_wfh;
    const oedema = Boolean(latest.oedema);

    if (
      oedema ||
      (typeof muac === "number" && muac < 11.5) ||
      muacBand === "RED" ||
      (typeof zWfh === "number" && zWfh < -3.0)
    ) {
      l1Class = "SAM";
      trigger = oedema
        ? "SAM_OEDEMA"
        : (typeof muac === "number" && muac < 11.5) || muacBand === "RED"
          ? "SAM_MUAC"
          : "SAM_WHZ";
      reasonHi = oedema
        ? "पैरों में सूजन पाई गई है — गंभीर कुपोषण संकेत।"
        : typeof muac === "number" && muac < 11.5
          ? `MUAC ${muac} सेमी (< 11.5 सेमी) — गंभीर तीव्र कुपोषण।`
          : muacBand === "RED"
            ? "MUAC लाल पट्टी (< 11.5 सेमी) — गंभीर तीव्र कुपोषण।"
            : `वजन-लंबाई मानक स्कोर (${zWfh}) -3 से नीचे है — गंभीर कुपोषण।`;
      reasonEn = oedema
        ? "Bilateral pitting oedema detected — severe acute malnutrition sign."
        : typeof muac === "number" && muac < 11.5
          ? `MUAC ${muac} cm (< 11.5 cm) — severe acute malnutrition.`
          : muacBand === "RED"
            ? "RED MUAC tape band (< 11.5 cm) — severe acute malnutrition."
            : `Weight-for-height z-score (${zWfh}) is below -3 SD — severe acute malnutrition.`;
    } else if (
      (typeof muac === "number" && muac < 12.5) ||
      muacBand === "YELLOW" ||
      (typeof zWfh === "number" && zWfh < -2.0)
    ) {
      l1Class = "MAM";
      trigger =
        (typeof muac === "number" && muac < 12.5) || muacBand === "YELLOW" ? "MAM_MUAC" : "MAM_WHZ";
      reasonHi =
        typeof muac === "number" && muac < 12.5
          ? `MUAC ${muac} सेमी (11.5–12.5 सेमी) — मध्यम कुपोषण।`
          : muacBand === "YELLOW"
            ? "MUAC पीली पट्टी (11.5–12.5 सेमी) — मध्यम कुपोषण।"
            : `वजन-लंबाई मानक स्कोर (${zWfh}) -2 से नीचे है — मध्यम कुपोषण।`;
      reasonEn =
        typeof muac === "number" && muac < 12.5
          ? `MUAC ${muac} cm (11.5–12.5 cm) — moderate acute malnutrition.`
          : muacBand === "YELLOW"
            ? "YELLOW MUAC tape band (11.5–12.5 cm) — moderate acute malnutrition."
            : `Weight-for-height z-score (${zWfh}) is below -2 SD — moderate acute malnutrition.`;
    }
  }

  // L2 Drift Rules (excluding DANGER_SIGN until L3 is computed)
  const l2Flags = [];
  const wtGain1m = latest && prev ? Number((latest.weight_kg - prev.weight_kg).toFixed(2)) : null;
  const wtGain2m = latest && prev2 ? Number((latest.weight_kg - prev2.weight_kg).toFixed(2)) : null;

  if (ageMonths < 24 && latest && prev && wtGain1m <= 0.1) {
    l2Flags.push("FLATLINE");
  }

  const thrFiltered = (thr || []).filter((t) => {
    if (t.deleted_at) return false;
    const colDate = sliceIsoDate(t.collected_on);
    if (colDate && colDate > asofStr) return false;
    if (t.period && String(t.period).slice(0, 7) > asofMonth) return false;
    return true;
  });
  let familyThrMissStreak = 0;
  for (const row of thrFiltered.sort((a, b) => String(a.period).localeCompare(String(b.period)))) {
    if (row.collected) {
      familyThrMissStreak = 0;
    } else if (row.collected === false && row.miss_reason && row.miss_reason !== "STOCKOUT") {
      familyThrMissStreak += 1;
    }
  }

  const illFiltered = (illness || []).filter((i) => {
    if (i.deleted_at) return false;
    const dt = sliceIsoDate(i.start || i.date);
    return !dt || dt <= asofStr;
  });
  const recentIllness = illFiltered.length > 0;

  const immFiltered = (immunisation || []).filter((im) => {
    if (im.deleted_at) return false;
    const given = sliceIsoDate(im.given);
    return !given || given <= asofStr;
  });
  const vaccinesEnabled = isVaccinesEnabled();
  const overdueVaccCount = vaccinesEnabled
    ? evaluateChildSchedule({
        dob: child.dob,
        records: immFiltered,
        asof: asofStr,
        graceDays: THRESHOLDS.vaccine.grace_days,
      }).filter((im) => im.status === "OVERDUE").length
    : 0;
  const migrated = child.status === "MIGRATED_OUT" && (!child.migrated_on || child.migrated_on <= asofStr);
  if (migrated) familyThrMissStreak = 0;
  if (familyThrMissStreak >= attendanceRationRules.thr_min_family_misses) {
    l2Flags.push("SILENT_DROPOFF");
  }
  if (vaccinesEnabled && overdueVaccCount > 0) {
    l2Flags.push("MISSED_VACCINE");
  }

  const closedDateSet = new Set(
    (centreDays || [])
      .filter((cd) => cd.open === false && cd.date)
      .map((cd) => sliceIsoDate(cd.date))
      .filter(Boolean),
  );
  const attFiltered = (attendance || [])
    .filter((a) => {
      if (a.deleted_at) return false;
      const dt = sliceIsoDate(a.date);
      return !dt || dt <= asofStr;
    })
    .sort((a, b) => String(b.date).localeCompare(String(a.date)));
  const openAtt =
    closedDateSet.size > 0
      ? attFiltered.filter((a) => !closedDateSet.has(sliceIsoDate(a.date)))
      : attFiltered;
  const recentAtt = openAtt.slice(0, 10);
  const absentCount = recentAtt.filter((a) => a.present === false).length;
  const hcmAbsences = openAtt.slice(0, attendanceRationRules.hcm_open_record_window)
    .filter((row) => row.present === false).length;
  const ageAtReviewMonths = child.dob ? ageDaysFromDob(child.dob, asofStr) / 30.4375 : ageMonths;
  if (!migrated && ageAtReviewMonths >= attendanceRationRules.hcm_min_age_months
    && hcmAbsences >= attendanceRationRules.hcm_min_absences) {
    l2Flags.push("HCM_DROPOFF");
  }

  // L3 Compact On-Device Logistic Risk (must run before DANGER_SIGN threshold check)
  const l3Features = latest
    ? {
        age_days: ageDays,
        sex: String(child.sex || "M").toUpperCase() === "M" ? 1 : 0,
        lbw: child.lbw ? 1 : 0,
        migrant_flag: child.migrant_flag ? 1 : 0,
        wealth_quintile: household?.wealth_quintile ?? household?.wealth_q ?? 2,
        sanitation_improved: household?.sanitation_improved ? 1 : 0,
        water_safe: household?.water_safe ? 1 : 0,
        bpl_card: household?.bpl_card ? 1 : 0,
        weight_kg: latest.weight_kg,
        len_ht_cm: latest.len_ht_cm,
        muac_cm: latest.muac_cm,
        oedema: latest.oedema ? 1 : 0,
        z_wfh: latest.z_wfh,
        z_wfa: latest.z_wfa,
        z_hfa: latest.z_hfa,
        wt_gain_1m: wtGain1m,
        wt_gain_2m: wtGain2m,
        z_wfh_delta_1m:
          typeof latest.z_wfh === "number" && typeof prev?.z_wfh === "number"
            ? Number((latest.z_wfh - prev.z_wfh).toFixed(3))
            : null,
        flatline_2m: l2Flags.includes("FLATLINE") ? 1 : 0,
        thr_missed_streak_family: familyThrMissStreak,
        hcm_attendance_rate: !migrated && recentAtt.length > 0 ? (recentAtt.length - absentCount) / recentAtt.length : 1,
        hcm_missed_streak: migrated ? 0 : absentCount,
        diarrhoea_14d: illFiltered.some((i) => i.type === "DIARRHOEA") ? 1 : 0,
        fever_14d: illFiltered.some((i) => i.type === "FEVER") ? 1 : 0,
        illness_count_60d: illFiltered.length,
        vaccines_overdue_cnt: overdueVaccCount,
        season: 2.0,
      }
    : null;

  const l3 = l3Features
    ? scoreCompactL3(l3Features)
    : (() => {
        const { q30, q60 } = getConformalQuantiles();
        return {
          p30: 0,
          p60: 0,
          p30Interval: conformalInterval(0, q30),
          p60Interval: conformalInterval(0, q60),
          topReasons: [],
        };
      })();

  // F12 Energy & Activity Check (L2 DANGER_SIGN)
  const lethargyEnabled = isFeatureEnabled("lethargy", true);
  let lethargicDays7d = 0;
  let lethargicToday = false;
  if (lethargyEnabled) {
    const asofMs = Date.parse(`${asofStr}T00:00:00Z`);
    const lethargicDateSet = new Set();
    for (const a of attFiltered) {
      if (!a.lethargic) continue;
      const dtStr = sliceIsoDate(a.date);
      if (!dtStr) continue;
      if (dtStr === asofStr) lethargicToday = true;
      const ms = Date.parse(`${dtStr}T00:00:00Z`);
      const diff = (asofMs - ms) / 86400000;
      if (diff >= 0 && diff <= THRESHOLDS.lethargy.lookback_days) {
        lethargicDateSet.add(dtStr);
      }
    }
    lethargicDays7d = lethargicDateSet.size;
    const baseYellowOrRed =
      l1Class !== "NORMAL" ||
      l2Flags.length > 0 ||
      l3.p30 >= (compactModel.thresholds?.p30_yellow ?? 0.2) ||
      l3.p60 >= (compactModel.thresholds?.p60_yellow ?? 0.25);
    const muacLow =
      latest?.muac_cm != null && Number(latest.muac_cm) < THRESHOLDS.lethargy.muac_danger_cm;
    if (
      lethargicDays7d >= THRESHOLDS.lethargy.min_count_alone ||
      (lethargicDays7d >= 1 && (baseYellowOrRed || recentIllness || muacLow))
    ) {
      l2Flags.push("DANGER_SIGN");
    }
  }

  const tier = mergeLayeredTier(l1Class, l2Flags, l3.p30, l3.p60);
  const dangerSignFired = l2Flags.includes("DANGER_SIGN");

  if (dangerSignFired && l1Class !== "SAM") {
    trigger = "DANGER_SIGN";
    reasonHi = "बच्चा सुस्त है (खतरे का संकेत) — बच्चे को आज ही ANM/PHC में दिखाएं।";
    reasonEn = "Child is lethargic (danger sign) — refer to ANM/PHC today.";
  } else if (l1Class === "NORMAL" && tier !== "GREEN") {
    if (l2Flags.includes("FLATLINE")) {
      trigger = "FLATLINE";
      reasonHi = `पिछले दो मापों में वजन नहीं बढ़ा (${prev.weight_kg} → ${latest.weight_kg} किग्रा)।`;
      reasonEn = `Weight has flatlined across the last 2 weighings (${prev.weight_kg} → ${latest.weight_kg} kg).`;
    } else if (l2Flags.includes("SILENT_DROPOFF")) {
      trigger = "SILENT_DROPOFF";
      reasonHi = "परिवार ने पिछले दो पोषाहार (THR) वितरण नहीं लिए।";
      reasonEn = "The family missed two take-home ration pickups.";
    } else if (l2Flags.includes("HCM_DROPOFF")) {
      trigger = "HCM_DROPOFF";
      reasonHi = "पिछले पाँच खुले केंद्र दिनों में बच्चे की कम से कम तीन अनुपस्थितियाँ दर्ज हैं।";
      reasonEn = "The child missed at least three of the last five recorded days the centre was open.";
    } else if (l2Flags.includes("MISSED_VACCINE")) {
      trigger = "MISSED_VACCINE";
      reasonHi = "टीकाकरण समय से बकाया है।";
      reasonEn = "Scheduled immunisation is overdue.";
    } else if (l3.topReasons.length > 0) {
      trigger = "EARLY_DRIFT";
      reasonHi = l3.topReasons[0].reason_hi;
      reasonEn = `Early growth drift signal (${l3.topReasons[0].feature.replace(/_/g, " ")}).`;
    }
  }

  const action = selectAction(ageBand, tier, trigger);
  const useEnglishActionCopy = tier !== "RED" || action.trigger === trigger;
  const actionEn = {
    ...action,
    action_title_en:
      (useEnglishActionCopy && action.action_title_en) ||
      (tier === "RED"
        ? "Arrange urgent referral"
        : tier === "YELLOW"
          ? "Conduct home visit & nutrition counselling"
          : "Continue routine growth monitoring"),
    action_detail_en:
      (useEnglishActionCopy && action.action_detail_en) ||
      (tier === "RED"
        ? "Arrange an urgent assessment and record the referral."
        : "Continue regular monthly growth monitoring and family nutrition counselling."),
  };

  const kalmanEnabled = isFeatureEnabled("kalman_growth", false);
  const kalman = includeForecast && kalmanEnabled ? evaluateKalmanGrowth(measurements, asofStr) : null;
  const forecast = !includeForecast || latest?.dq_flagged
    ? null
    : kalmanEnabled
      ? computeKalmanForecast(measurements, asofStr) || computeTrajectoryForecast(measurements, asofStr)
      : computeTrajectoryForecast(measurements, asofStr);
  const forecastWeeks = forecast ? forecast.weeksLow : null;

  return {
    ageDays,
    ageMonths,
    ageBand,
    ageMode: getAgeMode(ageMonths),
    latestMeas: latest,
    prevMeas: prev,
    l1Class,
    l2Flags,
    p30: l3.p30,
    p60: l3.p60,
    p30Interval: l3.p30Interval,
    p60Interval: l3.p60Interval,
    l3Features,
    l3Reasons: l3.topReasons,
    kalman,
    forecast,
    forecastWeeks,
    lethargicToday,
    lethargicDays7d,
    singleLethargyReminder: Boolean(lethargyEnabled && lethargicToday && !dangerSignFired),
    tier,
    trigger,
    reasonHi,
    reasonEn,
    action: actionEn,
  };
}

function integrityReadings(rows, asof, childId) {
  const day = (row) => recoveryDay(row.date || row.measured_at);
  return rows.filter((row) => row && !row.is_practice && !row.deleted_at
    && (!childId || !row.child_id || row.child_id === childId) && day(row) && day(row) <= asof)
    .sort((a, b) => day(a).localeCompare(day(b))
      || (Date.parse(a.measured_at || "") || 0) - (Date.parse(b.measured_at || "") || 0)
      || String(a.meas_id || "").localeCompare(String(b.meas_id || "")));
}

function periodIndex(period) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) return null;
  return Number(period.slice(0, 4)) * 12 + Number(period.slice(5));
}

export function contextualGainWarning({ asof, weight, measurements = [], thr = [], illness = [], childId }) {
  const day = recoveryDay(asof);
  if (!day || !Number.isFinite(weight)) return null;
  const previous = integrityReadings(measurements, day, childId).at(-1);
  if (!previous || previous.weight_kg == null
    || recoveryDaysBetween(day, recoveryDay(previous.date || previous.measured_at)) > integrityRules.gain_days
    || Number((weight - previous.weight_kg).toFixed(8)) <= integrityRules.gain_kg) return null;

  const hasRecentIllness = illness.some((row) => {
    if (!usableRecoveryRecord(row, childId)) return false;
    const start = recoveryDay(row.start || row.date);
    const end = recoveryDay(row.end) || start;
    return start && start <= day && recoveryDaysBetween(day, end) <= integrityRules.illness_days
      && (row.severity === "SEVERE" || row.type === "DIARRHOEA");
  });
  if (!hasRecentIllness) {
    const current = periodIndex(day.slice(0, 7));
    const periods = new Map();
    for (const row of thr) {
      if (!usableRecoveryRecord(row, childId)) continue;
      const month = periodIndex(row.period);
      if (month == null || month > current || month < current - 2) continue;
      periods.set(month, (periods.get(month) || []).concat(row));
    }
    const newest = Math.max(current - 2, ...periods.keys());
    const hasMisses = newest >= current - 1 && [newest, newest - 1].every((month) =>
      periods.get(month)?.every((row) => row.entitled !== false && row.collected === false
        && row.miss_reason && row.miss_reason !== "STOCKOUT"
        && (!row.collected_on || row.collected_on <= day)));
    if (!hasMisses) return null;
  }
  const code = "GAIN_DESPITE_THR_ILLNESS";
  return { code, ...integrityRules.warnings[code] };
}

export function evaluateChildRisk({
  child, measurements = [], illness = [], riskHistory = [], referrals = [], asof = "2026-10-15", ...context
}) {
  const day = recoveryDay(asof) || "2026-10-15";
  const inputs = { ...context, child, illness };
  const base = riskSnapshot({ ...inputs, measurements, asof: day });
  const kalmanEnabled = isFeatureEnabled("kalman_growth", false);
  const clean = measurements.filter((row) => {
    const measured = recoveryDay(row.date || row.measured_at);
    return measured && measured <= day && usableRecoveryRecord(row, child.child_id);
  }).sort((a, b) =>
    recoveryDay(a.date || a.measured_at).localeCompare(recoveryDay(b.date || b.measured_at))
    || String(a.measured_at || "").localeCompare(String(b.measured_at || ""))
    || String(a.meas_id || "").localeCompare(String(b.meas_id || "")));

  function snapshot(risk, date, cleanHistory) {
    const row = risk.latestMeas;
    return {
      date,
      child_id: child.child_id,
      measured_on: recoveryDay(row?.date || row?.measured_at),
      clean: Boolean(row && cleanHistory.includes(row)),
      age_months: row?.age_months ?? (row?.age_days ?? ageDaysFromDob(child.dob, date)) / 30.4375,
      weight_kg: row?.weight_kg,
      z_wfh: row?.z_wfh,
      muac_cm: row?.muac_cm,
      oedema: row?.oedema,
      tier: risk.tier,
      l1_class: risk.l1Class,
      l2_flags: risk.l2Flags,
      p30: risk.p30,
      p30_upper: risk.p30Interval.high,
      velocity_z: kalmanEnabled && cleanHistory.length
        ? Number((evaluateKalmanGrowth(cleanHistory, date)?.velocity_per_day ?? 0).toFixed(8)) : null,
      severe_illness: illness.some((item) => {
        const start = recoveryDay(item.start || item.date);
        return usableRecoveryRecord(item, child.child_id) && item.severity === "SEVERE"
          && start && start <= date
          && recoveryDaysBetween(date, recoveryDay(item.end) || start) <= THRESHOLDS.recovery.severe_illness_days;
      }),
    };
  }

  const previous = clean.filter((row) => row !== base.latestMeas);
  const firstRecent = previous.findIndex((row) => recoveryDaysBetween(day, recoveryDay(row.date || row.measured_at))
    <= THRESHOLDS.recovery.post_sam_window_days);
  const start = firstRecent < 0 ? Math.max(0, previous.length - 1) : Math.max(0, firstRecent - 1);
  const visits = previous.slice(start).map((row, index) => {
    const date = recoveryDay(row.date || row.measured_at);
    const history = previous.slice(0, start + index + 1);
    return snapshot(riskSnapshot({ ...inputs, measurements: history, asof: date, includeForecast: false }), date, history);
  });
  const transition = applyRecoveryHysteresis({
    current: snapshot(base, day, clean), visits, risk_history: riskHistory, referrals, kalman_enabled: kalmanEnabled,
  });
  const { tier, tierTransition, recoveryGateReason } = transition;
  const trigger = transition.trigger || base.trigger;
  const action = tier === base.tier ? base.action : {
    action_code: `ACT_${base.ageBand}_${tier === "RED" ? "RED_NRC_REFERRAL" : "YELLOW_COUNSEL"}`,
    action_title_en: tier === "RED" ? "Keep urgent follow-up" : "Continue close follow-up",
    action_title_hi: tier === "RED" ? "तुरंत फॉलो-अप जारी रखें" : "नज़दीकी फॉलो-अप जारी रखें",
    action_detail_en: "Review the recent readings and agree on the next follow-up visit.",
    action_detail_hi: "हाल के माप देखें और अगली फॉलो-अप भेंट तय करें।",
  };
  const showBaseReason = !recoveryGateReason || base.trigger !== "ROUTINE";
  const integrityHistory = integrityReadings(measurements, day, child.child_id);
  const last = integrityHistory.pop();
  const advisory = last && !child.is_practice && contextualGainWarning({
    asof: last.date || last.measured_at, weight: last.weight_kg, measurements: integrityHistory,
    thr: context.thr, illness, childId: child.child_id,
  });
  return {
    ...base, tier, tierTransition, recoveryGateReason, trigger, action,
    dataQualityWarnings: advisory ? [advisory] : [],
    reasonEn: showBaseReason ? base.reasonEn : "",
    reasonHi: showBaseReason ? base.reasonHi : "",
  };
}

const findingWords = Object.entries(voiceFindings.findings).map(([code, pattern]) => [
  code,
  new RegExp(`^(?:${pattern})$`, "i"),
]);
const findingBoundary = `[${voiceFindings.word_characters}]`;
const findingAlternatives = Object.values(voiceFindings.findings).join("|");
const findingWord = `(?<!${findingBoundary})(?:${findingAlternatives})(?!${findingBoundary})`;
const findingToken = new RegExp(findingWord, "gi");
const findingGroup = new RegExp(
  `(?<!${findingBoundary})(${voiceFindings.negative_prefix})?` +
    `(${findingWord}(?:${voiceFindings.conjunction}${findingWord})*)` +
    `(${voiceFindings.negative_suffix}(?!${findingBoundary}))?`,
  "gi",
);

/** Local Hindi/Hinglish voice utterance parser (offline fallback for /voice/extract). */
export function parseHindiVoiceUtterance(transcript = "") {
  const text = String(transcript).trim();
  const weightMatch =
    text.match(/(?:वजन|vajan|weight|wt)\s*[:\-]?\s*(\d+(?:\.\d+)?)/i) ||
    text.match(/(\d+(?:\.\d+)?)\s*(?:किलो|किग्रा|kg|kilo)/i);
  const heightMatch = text.match(/(?:लंबाई|ऊंचाई|कद|lambai|height|ht)\s*[:\-]?\s*(\d+(?:\.\d+)?)/i);
  const muacMatch = text.match(/(?:muac|एमयूएसी|बाँह|बाह)\s*[:\-]?\s*(\d+(?:\.\d+)?)/i);

  const present = new Set();
  const absent = new Set();
  for (const [, prefix, group, suffix] of text.matchAll(findingGroup)) {
    const observations = prefix || suffix ? absent : present;
    for (const [word] of group.matchAll(findingToken)) {
      const [code] = findingWords.find(([, pattern]) => pattern.test(word));
      observations.add(code);
    }
  }
  const oedemaPresent = present.has("OEDEMA");
  const oedemaAbsent = absent.has("OEDEMA");

  return {
    weight_kg: weightMatch ? Number(weightMatch[1]) : null,
    len_ht_cm: heightMatch ? Number(heightMatch[1]) : null,
    muac_cm: muacMatch ? Number(muacMatch[1]) : null,
    oedema: oedemaPresent === oedemaAbsent ? null : oedemaPresent,
    symptoms: Object.keys(voiceFindings.findings).filter(
      (code) => code !== "OEDEMA" && present.has(code) && !absent.has(code),
    ),
    ...(oedemaPresent && oedemaAbsent ? { unclear_fields: ["oedema"] } : {}),
    notes_hi: text,
  };
}
