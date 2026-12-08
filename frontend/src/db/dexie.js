import Dexie from "dexie";
import { familyCode } from "../lib/thrIds.js";

export const schemaVersion = import.meta.env?.SCHEMA_VERSION ?? "0.1.0";
export const db = new Dexie("NanhaKadamDB");

export const ID_PREFIXES = {
  village: "vil",
  ward: "wrd",
  users: "usr",
  facility: "fac",
  households: "hh",
  children: "chd",
  centre_day: "cd",
  measurements: "meas",
  attendance: "att",
  thr: "thr",
  thr_stock: "stk",
  illness: "ill",
  immunisation: "imm",
  visits: "vis",
  asha_notes: "note",
  alerts: "alrt",
  actions: "act",
  referrals: "ref",
  risk_reasons: "rsn",
  training_progress: "trn",
  vhsnd_session: "ses",
  supply_reports: "sup",
  counselling_plays: "ply",
  visit_plan: "pln",
  kb_snippets: "kb",
  sync_queue: "sync",
};

/**
 * Generate a collision-free prefixed string ID on the device for offline-first records.
 */
export function createId(prefix) {
  const uuid =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  return `${prefix}_${uuid}`;
}

export function createUuid36() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

/**
 * Build standard offline sync metadata fields for [sync] tables.
 * client_uuid is strictly 36 characters to match backend SyncRecord validation.
 */
export function buildSyncMeta(overrides = {}) {
  return {
    client_uuid: overrides.client_uuid ?? createUuid36(),
    updated_at: overrides.updated_at ?? new Date().toISOString(),
    version: overrides.version ?? 1,
    deleted_at: overrides.deleted_at ?? null,
  };
}

const SYNC_INDEXES = "client_uuid, updated_at, version, deleted_at";

// v1: initial Phase 1 starter schema (kept for clean upgrade path)
db.version(1).stores({
  metadata: "key",
  children: "++id, client_uuid, updated_at, version, deleted_at",
  measurements: "++id, client_uuid, updated_at, version, deleted_at",
  actions: "++id, client_uuid, updated_at, version, deleted_at",
  sync_queue: "++id, client_uuid, updated_at, version, deleted_at",
});

// v2: drop legacy ++id stores before recreating with canonical string keys
db.version(2).stores({
  metadata: null,
  children: null,
  measurements: null,
  actions: null,
  sync_queue: null,
});

// v3: full canonical offline schema aligned with docs/SCHEMA.md (v0.1.0)
db.version(3).stores({
  meta: "key",

  // Reference & master tables
  village: "village_id, block, district, state",
  ward: "ward_id, village_id, ward_no, is_hero, aww_user_id",
  users: "user_id, role, ward_id, training_status",
  facility: "facility_id, type, ward_id, village_id",
  households: "household_id, ward_id, migrant_flag",

  // [sync] operational tables
  children: `child_id, household_id, ward_id, dob, is_scripted, is_practice, status, ${SYNC_INDEXES}`,
  measurements: `meas_id, child_id, ward_id, date, measured_at, tier, l1_class, is_scripted, is_practice, ${SYNC_INDEXES}`,
  measurement_audit: `meas_id, entered_by, entered_at, entry_method, accepted, ${SYNC_INDEXES}`,
  attendance: `[child_id+date], child_id, ward_id, date, &attendance_id, ${SYNC_INDEXES}`,
  thr: `[child_id+period], child_id, ward_id, period, &thr_id, miss_reason, ${SYNC_INDEXES}`,
  illness: `ill_id, child_id, ward_id, start, type, ${SYNC_INDEXES}`,
  immunisation: `[child_id+vaccine], child_id, ward_id, vaccine, &imm_id, due, status, ${SYNC_INDEXES}`,
  visits: `visit_id, child_id, ward_id, user_id, planned, type, gps_status, ${SYNC_INDEXES}`,
  asha_notes: `note_id, child_id, ward_id, date, author, ${SYNC_INDEXES}`,
  actions: `action_id, child_id, created, tier, action_code, status, due, ${SYNC_INDEXES}`,
  referrals: `ref_id, child_id, ward_id, facility_id, created, status, ${SYNC_INDEXES}`,

  // Read-only / derived cache stores
  centre_day: "[ward_id+date], ward_id, date, &centre_day_id",
  thr_stock: "[ward_id+month], ward_id, month, &stock_id, stockout_flag",
  alerts: "alert_id, child_id, created, type, tier, escalated_to",
  risk: "[child_id+asof], child_id, asof, l1_class, tier",
  risk_reasons: "reason_id, child_id, asof, feature",
  training_progress: "[user_id+module+attempt], user_id, ward_id, module, &training_id, status",

  // Outbound offline mutation queue
  sync_queue: `queue_id, table, record_id, operation, status, created_at, ${SYNC_INDEXES}`,
});

// v4: additive VHSND session store for F2 batch weighing
db.version(4).stores({
  vhsnd_session: `session_id, ward_id, session_date, ended_at, ${SYNC_INDEXES}`,
});

// v5: additive supply_reports store for F10 THR bottleneck reporting
db.version(5).stores({
  supply_reports: `report_id, ward_id, month, kind, reported_at, ${SYNC_INDEXES}`,
});

// v6: Part 2 & Part 3 remaining stores (Sunaiye plays, Route plan, Poochhiye offline KB, isolated Abhyas sandbox)
db.version(6).stores({
  counselling_plays: `play_id, child_id, audio_id, user_id, ts, ${SYNC_INDEXES}`,
  visit_plan: "plan_id, user_id, date, child_id, seq",
  kb_snippets: "snippet_id, topic, age_band",
  practice_children: "child_id, ward_id",
  practice_measurements: "meas_id, child_id, date",
  practice_actions: "action_id, child_id, status",
  practice_progress: "case_id",
});

// v7: isolated adult maternal beneficiaries (Pregnant Women / Lactating Mothers)
db.version(7).stores({
  maternal_beneficiaries: "id, ward_id, category, tier",
});

db.version(8).stores({
  vhsnd_weight_checks: `session_id, ward_id, ${SYNC_INDEXES}`,
  practice_completion: "[user_id+case_id], user_id",
});

db.version(9).stores({
  followup_events: `event_id, ward_id, case_id, ${SYNC_INDEXES}`,
});

db.version(10).stores({
  practice_completion: "[user_id+case_id], user_id",
  visit_followup_events: `event_id, followup_id, child_id, ward_id, actor_id, ${SYNC_INDEXES}`,
});

// Either side of the merge may already have installed version 10.
db.version(11).stores({
  practice_completion: "[user_id+case_id], user_id",
  visit_followup_events: `event_id, followup_id, child_id, ward_id, actor_id, ${SYNC_INDEXES}`,
}).upgrade(async (tx) => {
  const previous = tx.table("followup_events");
  const events = await previous.filter((row) => Boolean(row.followup_id && row.stage)).toArray();
  await tx.table("visit_followup_events").bulkPut(events);
  await previous.bulkDelete(events.map((row) => row.event_id));
  await tx.table("sync_queue").filter((row) => row.table === "followup_events" && Boolean(row.payload?.stage))
    .modify({ table: "visit_followup_events" });
});

db.version(12).stores({
  households: `household_id, ward_id, migrant_flag, ${SYNC_INDEXES}`,
  household_location_updates: `event_id, household_id, ward_id, ${SYNC_INDEXES}`,
});

db.version(13).stores({
  thr_stock_ledger: `id, ward_id, cycle_month, [ward_id+cycle_month], ${SYNC_INDEXES}`,
  thr_callbacks: `id, ward_id, cycle_month, [ward_id+cycle_month], status, ${SYNC_INDEXES}`,
}).upgrade(async (tx) => {
  await tx.table("households").toCollection().modify((row) => {
    row.family_ration_code ||= familyCode(row.household_id);
  });
});

/**
 * Ensure IndexedDB is opened and schema_version is recorded in meta.
 */
export async function ensureDbReady() {
  await db.open();
  await db.meta.put({ key: "schema_version", value: schemaVersion });
  return db;
}

/**
 * Last-write-wins conflict resolution helper.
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
