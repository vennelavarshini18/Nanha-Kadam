import { buildSyncMeta, createId, db, ID_PREFIXES } from "../db/dexie.js";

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
 * Passive soft GPS check: never throws and never blocks saving.
 */
export function captureSoftPosition(household = null, timeoutMs = 3500) {
  return new Promise((resolve) => {
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      resolve({ lat: null, lng: null, dist_m: null, gps_status: "UNVERIFIED" });
      return;
    }

    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const lat = Number(pos.coords.latitude.toFixed(5));
        const lng = Number(pos.coords.longitude.toFixed(5));
        const acc = Number(pos.coords.accuracy || 999);
        let distM = null;
        if (household && typeof household.lat === "number" && typeof household.lng === "number") {
          distM = Math.round(haversineMeters(lat, lng, household.lat, household.lng));
        }
        const verified = distM !== null ? distM <= 150 : acc <= 150;
        resolve({
          lat,
          lng,
          dist_m: distM,
          gps_status: verified ? "VERIFIED" : "WEAK",
        });
      },
      () => {
        resolve({ lat: null, lng: null, dist_m: null, gps_status: "UNVERIFIED" });
      },
      { enableHighAccuracy: false, timeout: timeoutMs, maximumAge: 60000 },
    );
  });
}

export const GPS_BADGE_HI = {
  VERIFIED: "भेंट की पुष्टि हुई",
  WEAK: "भेंट दर्ज (कमज़ोर सिग्नल)",
  UNVERIFIED: "भेंट दर्ज (बिना स्थान)",
};

/**
 * Save a home visit with soft GPS verification into db.visits and db.sync_queue.
 */
export async function recordSoftHomeVisit({ child, household, outcome = "COMPLETED" }) {
  const geo = await captureSoftPosition(household);
  const nowIso = new Date().toISOString();
  const today = nowIso.slice(0, 10);
  const visitId = createId(ID_PREFIXES.visits);
  const meta = buildSyncMeta({ updated_at: nowIso });
  const wardNum = String(child.ward_id || "ward_3").replace("ward_", "");

  const visitRow = {
    visit_id: visitId,
    child_id: child.child_id,
    ward_id: child.ward_id,
    user_id: `usr_aww_${wardNum}`,
    planned: today,
    actual: today,
    type: "HOME_VISIT",
    lat: geo.lat,
    lng: geo.lng,
    dist_m: geo.dist_m,
    gps_status: geo.gps_status,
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
