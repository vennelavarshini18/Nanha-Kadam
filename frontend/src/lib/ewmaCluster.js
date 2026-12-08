import { shiftIsoDate } from "./replay.js";
import { sliceIsoDate } from "./riskEngine.js";
import { THRESHOLDS } from "./thresholds.js";

/**
 * Compute EWMA control chart values: E_t = lambda * r_t + (1 - lambda) * E_{t-1}.
 * Mirrors backend/app/services/cluster.py::compute_ewma_series.
 */
export function computeEwmaSeries(
  rates = [],
  lambda = THRESHOLDS.cluster.ewma_lambda ?? 0.3,
  initial = null,
) {
  if (!Array.isArray(rates) || rates.length === 0) return [];
  let e = Number(initial !== null && initial !== undefined ? initial : rates[0]) || 0;
  const out = [];
  for (const r of rates) {
    e = lambda * Number(r || 0) + (1 - lambda) * e;
    out.push(Number(e.toFixed(4)));
  }
  return out;
}

/**
 * Binomial EWMA Upper Control Limit: p0 + L * sqrt((p0 * (1 - p0) / n) * (lam / (2 - lam))).
 * Mirrors backend/app/services/cluster.py::ewma_ucl.
 */
export function computeEwmaUcl(
  baselineRate = 0.05,
  nActive = 1,
  lambda = THRESHOLDS.cluster.ewma_lambda ?? 0.3,
  L = 2.7,
) {
  const p0 = Math.max(Number(baselineRate) || 0, 0.04);
  const n = Math.max(Number(nActive) || 1, 1);
  const sigma = Math.sqrt((p0 * (1 - p0) / n) * (lambda / (2 - lambda)));
  return Number((p0 + L * sigma).toFixed(4));
}

function medianValue(nums = []) {
  if (!nums.length) return 0;
  const sorted = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

/**
 * Build a 12-week local EWMA history for a ward using ops_scope children (`!is_practice`).
 */
export function buildWardEwmaHistory({
  wardId = "ward_3",
  evaluatedChildren = [],
  detailsMap = {},
  asof = "2026-10-15",
  weeks = 12,
} = {}) {
  const asofStr = sliceIsoDate(asof) || "2026-10-15";
  const wardItems = (evaluatedChildren || []).filter(
    (it) => it?.child && !it.child.is_practice && it.child.ward_id === wardId,
  );
  const total = wardItems.length;
  const points = [];

  for (let i = weeks - 1; i >= 0; i--) {
    const wkDate = shiftIsoDate(asofStr, -(i * 7));
    let flagged = 0;
    if (i === 0) {
      flagged = wardItems.filter(
        (it) => it.risk?.tier !== "GREEN" && (it.risk?.l1Class === "NORMAL" || (it.risk?.l2Flags || []).length > 0),
      ).length;
    } else {
      for (const { child } of wardItems) {
        const det = detailsMap[child.child_id] || {};
        const measUpTo = (det.measurements || [])
          .filter((m) => {
            if (m.deleted_at) return false;
            const dt = sliceIsoDate(m.date || m.measured_at);
            return !dt || dt <= wkDate;
          })
          .sort((a, b) =>
            String(b.date || b.measured_at || "").localeCompare(String(a.date || a.measured_at || "")),
          );
        const latest = measUpTo[0];
        const prev = measUpTo[1];
        const hasFlatline =
          latest &&
          prev &&
          typeof latest.weight_kg === "number" &&
          typeof prev.weight_kg === "number" &&
          latest.weight_kg - prev.weight_kg <= 0.1;
        const hasRecentIll = (det.illness || []).some((ill) => {
          const dt = sliceIsoDate(ill.start || ill.onset_date);
          return dt && dt <= wkDate && dt >= shiftIsoDate(wkDate, -14);
        });
        const isRaisedNormal =
          latest && (latest.l1_class === "NORMAL" || latest.l1_class == null) && (hasFlatline || hasRecentIll || (latest.tier && latest.tier !== "GREEN"));
        if (isRaisedNormal) flagged += 1;
      }
    }
    const rate = total > 0 ? Number((flagged / total).toFixed(4)) : 0;
    points.push({
      weekDate: wkDate,
      label: wkDate.slice(5, 10),
      flagged,
      total,
      rate,
      pct: Number((rate * 100).toFixed(1)),
    });
  }

  const pastRates = points.slice(0, -1).map((p) => p.rate);
  const baseRate = Math.max(medianValue(pastRates.slice(-(THRESHOLDS.cluster.baseline_weeks || 8))), 0.04);
  const ewmaArr = computeEwmaSeries(
    points.map((p) => p.rate),
    THRESHOLDS.cluster.ewma_lambda ?? 0.3,
    baseRate,
  );
  const ucl = computeEwmaUcl(baseRate, total, THRESHOLDS.cluster.ewma_lambda ?? 0.3, 2.7);
  const latestPt = points[points.length - 1] || { rate: 0, pct: 0, flagged: 0 };
  const latestEwma = ewmaArr[ewmaArr.length - 1] ?? 0;

  return {
    wardId,
    points: points.map((p, idx) => ({
      ...p,
      ewma: ewmaArr[idx] ?? p.rate,
      ewmaPct: Number(((ewmaArr[idx] ?? p.rate) * 100).toFixed(1)),
    })),
    baselineRate: Number(baseRate.toFixed(4)),
    baselinePct: Number((baseRate * 100).toFixed(1)),
    ewma: latestEwma,
    ewmaPct: Number((latestEwma * 100).toFixed(1)),
    ucl,
    uclPct: Number((ucl * 100).toFixed(1)),
    clusterAlert:
      total >= THRESHOLDS.dq.min_measurements_for_rate &&
      latestPt.rate >= THRESHOLDS.cluster.rate_min &&
      latestPt.flagged >= THRESHOLDS.cluster.n_min &&
      (latestEwma >= ucl || latestPt.rate >= THRESHOLDS.cluster.baseline_multiplier * baseRate),
  };
}

/**
 * Terminal-digit heaping check per ward (Part 2 §F9).
 */
export function detectWardHeapingShare({
  wardId,
  wardLabel,
  evaluatedChildren = [],
  detailsMap = {},
  asof = "2026-10-15",
} = {}) {
  const asofStr = sliceIsoDate(asof) || "2026-10-15";
  const digits = {};
  let total = 0;

  for (const { child } of evaluatedChildren) {
    if (!child || child.is_practice || child.ward_id !== wardId) continue;
    for (const m of detailsMap[child.child_id]?.measurements || []) {
      if (m.deleted_at || typeof m.weight_kg !== "number") continue;
      const dt = sliceIsoDate(m.date || m.measured_at);
      if (dt && dt > asofStr) continue;
      total += 1;
      const d = Math.round(m.weight_kg * 10) % 10;
      digits[d] = (digits[d] || 0) + 1;
    }
  }

  if (total < THRESHOLDS.dq.heaping_min_n) {
    return { wardId, total, isHeaping: false, sharePct: 0, topDigit: null };
  }

  let topDigit = 0;
  let maxCount = 0;
  for (const [d, cnt] of Object.entries(digits)) {
    if (cnt > maxCount) {
      maxCount = cnt;
      topDigit = Number(d);
    }
  }
  const share = maxCount / total;
  const sharePct = Math.round(share * 1000) / 10;
  const isHeaping = share > THRESHOLDS.dq.heaping_share_max;
  const wLabel = wardLabel || wardId;

  return {
    wardId,
    total,
    topDigit,
    sharePct,
    isHeaping,
    coachingDraftHi: `${wLabel}: वजन के ${sharePct}% माप .${topDigit} पर गोल पाए गए (सामान्य <40%) — कृपया अगली विज़िट में डिजिटल तराजू पढ़ने का संक्षिप्त अभ्यास कराएं।`,
    coachingDraftEn: `${wLabel}: ${sharePct}% of weights end in .${topDigit} (>40% threshold) — please do a quick scale-reading refresher.`,
  };
}

/**
 * Compute 3-month stacked THR cause split across recent months `<= asofMonth` (Part 2 §F10).
 */
export function compute3MonthThrBreakdown({
  evaluatedChildren = [],
  detailsMap = {},
  asof = "2026-10-15",
} = {}) {
  const asofMonth = (sliceIsoDate(asof) || "2026-10-15").slice(0, 7);
  const byMonth = {};

  for (const { child } of evaluatedChildren) {
    if (!child || child.is_practice) continue;
    for (const t of detailsMap[child.child_id]?.thr || []) {
      if (t.deleted_at) continue;
      const period = String(t.period || t.distribution_date || "").slice(0, 7);
      if (!/^\d{4}-\d{2}$/.test(period) || period > asofMonth) continue;
      if (!byMonth[period]) {
        byMonth[period] = { period, collected: 0, stockout: 0, familyAbsent: 0, migrated: 0, total: 0 };
      }
      const bucket = byMonth[period];
      bucket.total += 1;
      if (t.collected) bucket.collected += 1;
      else if (t.miss_reason === "STOCKOUT") bucket.stockout += 1;
      else if (t.miss_reason === "MIGRATED") bucket.migrated += 1;
      else bucket.familyAbsent += 1;
    }
  }

  return Object.values(byMonth)
    .sort((a, b) => a.period.localeCompare(b.period))
    .slice(-3);
}

/**
 * Local fallback matching GET /api/v1/supervisor/visits/summary (0 raw GPS coordinates).
 */
export function computeLocalVisitsSummary({
  evaluatedChildren = [],
  detailsMap = {},
  asof = "2026-10-15",
} = {}) {
  const asofStr = sliceIsoDate(asof) || "2026-10-15";
  const byWard = {};
  for (const wid of ["ward_1", "ward_2", "ward_3", "ward_4", "ward_5"]) {
    byWard[wid] = { ward_id: wid, total_visits: 0, verified_count: 0, near_count: 0, unverified_count: 0, verified_pct: 0 };
  }

  for (const { child } of evaluatedChildren) {
    if (!child || child.is_practice) continue;
    const wid = child.ward_id || "ward_3";
    const row = byWard[wid] || (byWard[wid] = { ward_id: wid, total_visits: 0, verified_count: 0, near_count: 0, unverified_count: 0, verified_pct: 0 });
    for (const v of detailsMap[child.child_id]?.visits || []) {
      if (v.deleted_at) continue;
      const dt = sliceIsoDate(v.actual || v.visit_date || v.planned);
      if (dt && dt > asofStr) continue;
      row.total_visits += 1;
      if (v.gps_status === "VERIFIED") row.verified_count += 1;
      else if (v.gps_status === "NEAR") row.near_count += 1;
      else row.unverified_count += 1;
      if (v.gps_coaching) row.coaching_count = (row.coaching_count || 0) + 1;
    }
  }

  const wards = Object.values(byWard).map((w) => ({
    ...w,
    verified_pct: w.total_visits > 0 ? Math.round((w.verified_count / w.total_visits) * 1000) / 10 : 0,
  }));
  const total_visits = wards.reduce((s, w) => s + w.total_visits, 0);
  const verified_count = wards.reduce((s, w) => s + w.verified_count, 0);
  return {
    total_visits,
    verified_count,
    verified_pct: total_visits > 0 ? Math.round((verified_count / total_visits) * 1000) / 10 : 0,
    coaching_count: wards.reduce((sum, ward) => sum + (ward.coaching_count || 0), 0),
    wards,
  };
}
