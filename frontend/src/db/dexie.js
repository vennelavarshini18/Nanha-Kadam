import Dexie from "dexie";

export const schemaVersion = "0.1.0";
export const db = new Dexie("NanhaKadamDB");

const SYNC_INDEXES = "client_uuid, updated_at, version, deleted_at";

db.version(2)
  .stores({
    meta: "key",
    // [sync] operational tables
    children: `child_id, household_id, ward_id, ${SYNC_INDEXES}`,
    measurements: `meas_id, child_id, date, ${SYNC_INDEXES}`,
    attendance: `[child_id+date], child_id, date, ${SYNC_INDEXES}`,
    illness: `ill_id, child_id, start, ${SYNC_INDEXES}`,
    immunisation: `[child_id+vaccine], child_id, vaccine, ${SYNC_INDEXES}`,
    visits: `visit_id, child_id, planned, ${SYNC_INDEXES}`,
    asha_notes: `note_id, child_id, date, ${SYNC_INDEXES}`,
    actions: `action_id, child_id, status, due, ${SYNC_INDEXES}`,
    referrals: `ref_id, child_id, status, ${SYNC_INDEXES}`,
    // Read-only reference / cache stores
    ward: "ward_id, village_id, ward_no, is_hero",
    users: "user_id, role, ward_id",
    centre_day: "[ward_id+date], ward_id, date",
    thr: "[child_id+period], child_id, period",
    risk: "[child_id+asof], child_id, asof, tier",
    risk_reasons: "reason_id, child_id, asof",
    // Outbound offline mutation queue
    sync_queue: `++id, table, ${SYNC_INDEXES}`,
  })
  .upgrade((transaction) =>
    transaction.table("meta").put({ key: "schema_version", value: schemaVersion }),
  );

/**
 * Last-write-wins conflict resolution helper stub.
 * Compares version first, then UTC updated_at timestamp.
 * @param {object} localRecord
 * @param {object} remoteRecord
 * @returns {object} winning record
 */
export function resolveLastWriteWins(localRecord, remoteRecord) {
  if (!localRecord) return remoteRecord;
  if (!remoteRecord) return localRecord;

  const localVersion = Number(localRecord.version ?? 0);
  const remoteVersion = Number(remoteRecord.version ?? 0);
  if (remoteVersion !== localVersion) {
    return remoteVersion > localVersion ? remoteRecord : localRecord;
  }

  const localTs = Date.parse(localRecord.updated_at || "") || 0;
  const remoteTs = Date.parse(remoteRecord.updated_at || "") || 0;
  return remoteTs >= localTs ? remoteRecord : localRecord;
}

/**
 * Upserts a [sync] record into the local IndexedDB table using last-write-wins.
 * @param {string} tableName
 * @param {object} incomingRecord
 */
export async function upsertWithConflictResolution(tableName, incomingRecord) {
  const table = db.table(tableName);
  const existing = await table
    .where("client_uuid")
    .equals(incomingRecord.client_uuid)
    .first();
  const winner = resolveLastWriteWins(existing, incomingRecord);
  return table.put(winner);
}
