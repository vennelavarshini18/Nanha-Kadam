import { sliceIsoDate } from "./riskEngine.js";
import { apiUrl, getAuthToken } from "./syncClient.js";

export const REPLAY_FRAME_COUNT = 13;
export { sliceIsoDate };

export function shiftIsoDate(isoDate, deltaDays) {
  const base = sliceIsoDate(isoDate) || "2026-10-15";
  const ms = Date.parse(`${base}T00:00:00Z`);
  if (!Number.isFinite(ms)) return base;
  return new Date(ms + Number(deltaDays) * 86400000).toISOString().slice(0, 10);
}

/**
 * Build `frameCount` (default 13) weekly ISO dates ending on `endAsof`.
 */
export function buildReplayDates(endAsof = "2026-10-15", frameCount = REPLAY_FRAME_COUNT) {
  const count = Math.max(1, Number(frameCount) || REPLAY_FRAME_COUNT);
  const endStr = sliceIsoDate(endAsof) || "2026-10-15";
  const out = [];
  for (let i = 0; i < count; i++) {
    const weeksBeforeEnd = count - 1 - i;
    out.push(shiftIsoDate(endStr, -(weeksBeforeEnd * 7)));
  }
  return out;
}

export function filterRecordsByAsof(
  records = [],
  asof,
  {
    dateKeys = ["date", "measured_at", "start", "onset_date", "created", "actual", "planned", "reported_at", "ts"],
    periodKeys = [],
  } = {},
) {
  const asofStr = sliceIsoDate(asof);
  if (!asofStr) return (records || []).filter((r) => !r?.deleted_at);
  const asofMonth = asofStr.slice(0, 7);

  return (records || []).filter((rec) => {
    if (!rec || rec.deleted_at) return false;
    for (const k of dateKeys) {
      const dt = sliceIsoDate(rec[k]);
      if (dt) return dt <= asofStr;
    }
    for (const pk of periodKeys) {
      const pVal = String(rec[pk] || "").slice(0, 7);
      if (/^\d{4}-\d{2}$/.test(pVal)) return pVal <= asofMonth;
    }
    return true;
  });
}

export function filterImmunisationsByAsof(records = [], asof) {
  const asofStr = sliceIsoDate(asof);
  if (!asofStr) return (records || []).filter((r) => !r?.deleted_at);

  return (records || [])
    .filter((rec) => !rec?.deleted_at)
    .map((rec) => {
      const dueStr = sliceIsoDate(rec.due || rec.due_date);
      const givenStr = sliceIsoDate(rec.given || rec.given_date);
      if (givenStr && givenStr > asofStr) {
        return {
          ...rec,
          given: null,
          given_date: null,
          status: dueStr && dueStr <= asofStr ? "DUE" : "UPCOMING",
          source: null,
        };
      }
      return rec;
    });
}

/**
 * Pure asof snapshot filter matching `WHERE date <= asof` with zero future leakage.
 */
export function filterSectorDataByAsof(data = {}, asof = "2026-10-15") {
  const asofStr = sliceIsoDate(asof) || "2026-10-15";

  const measurements = filterRecordsByAsof(data.measurements, asofStr, {
    dateKeys: ["date", "measured_at"],
  });
  const attendance = filterRecordsByAsof(data.attendance, asofStr, {
    dateKeys: ["date"],
  });
  const thr = filterRecordsByAsof(data.thr, asofStr, {
    dateKeys: ["distribution_date", "collected_on", "date"],
    periodKeys: ["period"],
  });
  const illness = filterRecordsByAsof(data.illness, asofStr, {
    dateKeys: ["start", "onset_date", "date"],
  });
  const immunisation = filterImmunisationsByAsof(data.immunisation, asofStr);
  const visits = filterRecordsByAsof(data.visits, asofStr, {
    dateKeys: ["actual", "visit_date", "planned"],
  });
  const ashaNotes = filterRecordsByAsof(data.ashaNotes || data.asha_notes, asofStr, {
    dateKeys: ["date", "created_at"],
  });
  const actions = filterRecordsByAsof(data.actions, asofStr, {
    dateKeys: ["created"],
  }).map((act) => {
    const resDt = sliceIsoDate(act.resolved_at);
    if (resDt && resDt > asofStr) {
      return { ...act, status: "OPEN", resolved_at: null };
    }
    return act;
  });
  const referrals = filterRecordsByAsof(data.referrals, asofStr, {
    dateKeys: ["created", "referred_at"],
  });
  const thrStock = filterRecordsByAsof(data.thrStock || data.thr_stock, asofStr, {
    dateKeys: ["date"],
    periodKeys: ["month"],
  });
  const counsellingPlays = filterRecordsByAsof(data.counsellingPlays || data.counselling_plays, asofStr, {
    dateKeys: ["ts"],
  });

  return {
    measurements,
    attendance,
    thr,
    illness,
    immunisation,
    visits,
    ashaNotes,
    actions,
    referrals,
    thrStock,
    counsellingPlays,
  };
}

/**
 * Optional online fast-path for precomputed weekly frames (`GET /api/v1/replay/frames`).
 * Returns null cleanly when offline or endpoint is unavailable so device uses local asof scoring.
 */
export async function fetchReplayFrames({ wardId = "ward_3", fromDate, toDate, session = null } = {}) {
  if (typeof navigator !== "undefined" && !navigator.onLine) return null;
  if (typeof fetch !== "function") return null;

  try {
    const token = await getAuthToken(session);
    const params = new URLSearchParams();
    if (wardId) params.set("ward_id", wardId);
    if (fromDate) params.set("from", sliceIsoDate(fromDate));
    if (toDate) params.set("to", sliceIsoDate(toDate));
    const res = await fetch(apiUrl(`/api/v1/replay/frames?${params.toString()}`), {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) return null;
    const data = await res.json();
    const frames = Array.isArray(data) ? data : data?.frames;
    return Array.isArray(frames) ? { frames, source: "server" } : null;
  } catch {
    return null;
  }
}
