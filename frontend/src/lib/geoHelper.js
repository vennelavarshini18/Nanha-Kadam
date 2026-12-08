import { buildSyncMeta, createId, db, ID_PREFIXES } from "../db/dexie.js";
import { isFeatureEnabled } from "./features.js";
import { THRESHOLDS } from "./thresholds.js";

export const GPS_DEFAULTS = {
  radius_m: THRESHOLDS.gps.radius_m,
  near_multiplier: THRESHOLDS.gps.near_multiplier,
  max_accuracy_m: THRESHOLDS.gps.max_accuracy_m,
  timeout_s: THRESHOLDS.gps.timeout_s,
  same_household_window_min: THRESHOLDS.gps.same_household_window_min,
};

const householdGpsCache = new Map();
let previousVerified = null;

export function detectVisitCoaching(previous, current, cfg = GPS_DEFAULTS) {
  if (!previous || previous.workerId !== current.workerId || previous.householdId === current.householdId) return null;
  const elapsed = current.ts - previous.ts;
  if (elapsed <= 0 || elapsed > 120_000) return null;
  const distance = haversineMeters(previous.lat, previous.lng, current.lat, current.lng);
  if (distance >= 8000) return "FAST_TRAVEL";
  if (distance === 0 && haversineMeters(previous.pin.lat, previous.pin.lng, current.pin.lat, current.pin.lng) > cfg.radius_m) {
    return "REPEATED_FIX";
  }
  return null;
}

function toRad(deg) {
  return (deg * Math.PI) / 180;
}

export function haversineMeters(lat1, lng1, lat2, lng2) {
  const R = 6371000;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/**
 * Pure bucket classifier from Haversine distance & GPS accuracy (no raw coordinates).
 */
export function classifyGpsDistance(
  distM,
  accuracyM = null,
  cfg = GPS_DEFAULTS,
) {
  const radiusM = cfg.radius_m ?? GPS_DEFAULTS.radius_m;
  const nearMaxM = radiusM * (cfg.near_multiplier ?? GPS_DEFAULTS.near_multiplier);
  const maxAccM = cfg.max_accuracy_m ?? GPS_DEFAULTS.max_accuracy_m;

  if (accuracyM != null && accuracyM > maxAccM) {
    return { gps_status: "UNVERIFIED", dist_bucket: "UNVERIFIED" };
  }
  if (distM == null || !Number.isFinite(distM)) {
    return { gps_status: "UNVERIFIED", dist_bucket: "UNVERIFIED" };
  }
  if (distM <= radiusM) {
    return { gps_status: "VERIFIED", dist_bucket: "<=150m" };
  }
  if (distM <= nearMaxM) {
    return { gps_status: "NEAR", dist_bucket: "<=450m" };
  }
  return { gps_status: "UNVERIFIED", dist_bucket: ">450m" };
}

/**
 * Passive soft GPS check: never throws, never blocks saving, and never returns raw lat/lng.
 */
export function captureSoftPosition(household = null, timeoutMs = GPS_DEFAULTS.timeout_s * 1000, workerId = null) {
  const unavailable = { dist_bucket: "UNVERIFIED", accuracy_m: null, gps_status: "UNVERIFIED" };
  if (!isFeatureEnabled("gps", true)) return Promise.resolve(unavailable);
  const hhId = household?.household_id;
  if (hhId && householdGpsCache.has(hhId)) {
    const cached = householdGpsCache.get(hhId);
    const maxAgeMs = (GPS_DEFAULTS.same_household_window_min ?? 30) * 60 * 1000;
    if (Date.now() - cached.ts <= maxAgeMs) {
      return Promise.resolve({
        dist_bucket: cached.dist_bucket,
        accuracy_m: cached.accuracy_m,
        gps_status: cached.gps_status,
      });
    }
    householdGpsCache.delete(hhId);
  }

  return new Promise((resolve) => {

    if (
      typeof navigator === "undefined" ||
      !navigator.geolocation ||
      !household ||
      typeof household.lat !== "number" ||
      typeof household.lng !== "number"
    ) {
      resolve(unavailable);
      return;
    }

    let finished = false;
    const finish = (result) => {
      if (finished) return;
      finished = true;
      clearTimeout(deadline);
      resolve(result);
    };
    const fallback = () => finish(unavailable);
    const deadline = setTimeout(fallback, timeoutMs);
    try {
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          if (finished) return;
          const lat = Number(pos.coords.latitude);
          const lng = Number(pos.coords.longitude);
          const accuracy = pos.coords.accuracy;
          const { gps_status, dist_bucket } = classifyGpsDistance(
            haversineMeters(lat, lng, household.lat, household.lng),
            accuracy,
          );
          let gps_coaching = null;
          if (gps_status === "VERIFIED" && workerId && hhId && Number.isFinite(accuracy)) {
            // Keep just the previous fix in memory. The outbox receives only the coaching code.
            const pin = { lat: household.lat, lng: household.lng };
            const current = { workerId, householdId: hhId, lat, lng, pin, ts: pos.timestamp };
            gps_coaching = detectVisitCoaching(previousVerified, current);
            previousVerified = current;
            setTimeout(() => {
              if (previousVerified === current) previousVerified = null;
            }, 120_000);
          }
          const result = {
            dist_bucket,
            accuracy_m: Number.isFinite(accuracy) ? Math.round(accuracy) : null,
            gps_status,
          };
          if (hhId) householdGpsCache.set(hhId, { ...result, ts: Date.now() });
          finish({ ...result, gps_coaching });
        },
        fallback,
        { enableHighAccuracy: true, timeout: timeoutMs, maximumAge: 60000 },
      );
    } catch {
      fallback();
    }
  });
}

export const GPS_BADGE_HI = {
  VERIFIED: "✓ भ्रमण पुष्ट",
  NEAR: "भ्रमण दर्ज (नज़दीक)",
  WEAK: "भेंट दर्ज (कमज़ोर सिग्नल)",
  UNVERIFIED: "भेंट दर्ज (बिना स्थान)",
};

/**
 * Save a home visit with privacy-preserving soft GPS verification (no raw lat/lng).
 */
export async function recordSoftHomeVisit({ child, household, outcome = "COMPLETED", userId }) {
  const wardNum = String(child.ward_id || "ward_3").replace("ward_", "");
  const workerId = userId || `usr_aww_${wardNum}`;
  const geo = await captureSoftPosition(household, undefined, workerId);
  const nowIso = new Date().toISOString();
  const today = nowIso.slice(0, 10);
  const visitId = createId(ID_PREFIXES.visits);
  const meta = buildSyncMeta({ updated_at: nowIso });


  const visitRow = {
    visit_id: visitId,
    child_id: child.child_id,
    ward_id: child.ward_id,
    user_id: workerId,
    planned: today,
    actual: today,
    type: "HOME_VISIT",
    dist_bucket: geo.dist_bucket,
    accuracy_m: geo.accuracy_m,
    gps_status: geo.gps_status,
    gps_coaching: geo.gps_coaching ?? null,
    outcome,
    ...meta,
  };

  const syncRow = {
    queue_id: createId(ID_PREFIXES.sync_queue),
    table: "visits",
    record_id: visitId,
    operation: "UPSERT",
    status: "PENDING",
    created_at: nowIso,
    payload: visitRow,
    ...meta,
  };

  await db.transaction("rw", db.visits, db.sync_queue, async () => {
    await db.visits.put(visitRow);
    await db.sync_queue.put(syncRow);
  });

  return {
    visitRow,
    badgeText: GPS_BADGE_HI[geo.gps_status] || GPS_BADGE_HI.UNVERIFIED,
  };
}

/**
 * Update/replace household GPS pin strictly locally on device (F5 "पिन बदलें");
 * raw coordinates are never queued or sent to /sync/push.
 */
export function updateHouseholdPin(household, timeoutMs = GPS_DEFAULTS.timeout_s * 1000) {
  return new Promise((resolve) => {
    if (!household?.household_id) {
      resolve({ ok: false, message_hi: "परिवार की जानकारी नहीं मिली।" });
      return;
    }
    householdGpsCache.delete(household.household_id);

    if (typeof navigator === "undefined" || !navigator.geolocation) {
      resolve({ ok: false, message_hi: "इस डिवाइस पर GPS उपलब्ध नहीं है।" });
      return;
    }

    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        const lat = Number(pos.coords.latitude.toFixed(6));
        const lng = Number(pos.coords.longitude.toFixed(6));
        const acc = pos.coords.accuracy != null ? Math.round(Number(pos.coords.accuracy)) : null;
        if (acc !== null && acc > GPS_DEFAULTS.max_accuracy_m) {
          resolve({ ok: false, message_hi: "GPS सिग्नल कमज़ोर है — बाहर आकर दोबारा पिन बदलें।" });
          return;
        }
        await db.households.put({
          ...household,
          lat,
          lng,
          gps_pin_updated_at: new Date().toISOString(),
        });
        householdGpsCache.set(household.household_id, {
          dist_bucket: "<=150m",
          accuracy_m: acc,
          gps_status: "VERIFIED",
          ts: Date.now(),
        });
        resolve({ ok: true, message_hi: "✓ घर का स्थान पिन अपडेट किया गया (डिवाइस पर सुरक्षित)" });
      },
      () => {
        resolve({ ok: false, message_hi: "स्थान अनुमति नहीं मिली — पिन नहीं बदला गया।" });
      },
      { enableHighAccuracy: true, timeout: timeoutMs, maximumAge: 0 },
    );
  });
}
