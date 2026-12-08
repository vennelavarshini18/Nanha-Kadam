import Dexie from "dexie";
import { encryptText, fieldEncryptionMiddleware, generateFieldKey, isProtectedStore, transformRecord } from "./fieldCrypto.js";

export const schemaVersion = import.meta.env?.SCHEMA_VERSION ?? "0.1.0";
const LEGACY_DB = "NanhaKadamDB";
const vault = new Dexie("NanhaKadamAccountVault");
vault.version(1).stores({ accountKeys: "account", state: "key" });
export let db;
let activeAccount = null;
let activeKey = null;
let accountGeneration = 0;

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
db = configureDb(LEGACY_DB);

function configureDb(name, encrypted = false) {
  const database = new Dexie(name);
  // v1: initial Phase 1 starter schema (kept for clean upgrade path)
  database.version(1).stores({
    metadata: "key",
    children: "++id, client_uuid, updated_at, version, deleted_at",
    measurements: "++id, client_uuid, updated_at, version, deleted_at",
    actions: "++id, client_uuid, updated_at, version, deleted_at",
    sync_queue: "++id, client_uuid, updated_at, version, deleted_at",
  });

  // v2: drop legacy ++id stores before recreating with canonical string keys
  database.version(2).stores({
    metadata: null,
    children: null,
    measurements: null,
    actions: null,
    sync_queue: null,
  });

  // v3: full canonical offline schema aligned with docs/SCHEMA.md (v0.1.0)
  database.version(3).stores({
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
  database.version(4).stores({
    vhsnd_session: `session_id, ward_id, session_date, ended_at, ${SYNC_INDEXES}`,
  });

  // v5: additive supply_reports store for F10 THR bottleneck reporting
  database.version(5).stores({
    supply_reports: `report_id, ward_id, month, kind, reported_at, ${SYNC_INDEXES}`,
  });

  // v6: Part 2 & Part 3 remaining stores (Sunaiye plays, Route plan, Poochhiye offline KB, isolated Abhyas sandbox)
  database.version(6).stores({
    counselling_plays: `play_id, child_id, audio_id, user_id, ts, ${SYNC_INDEXES}`,
    visit_plan: "plan_id, user_id, date, child_id, seq",
    kb_snippets: "snippet_id, topic, age_band",
    practice_children: "child_id, ward_id",
    practice_measurements: "meas_id, child_id, date",
    practice_actions: "action_id, child_id, status",
    practice_progress: "case_id",
  });

  // v7: isolated adult maternal beneficiaries (Pregnant Women / Lactating Mothers)
  database.version(7).stores({
    maternal_beneficiaries: "id, ward_id, category, tier",
  });

  database.version(8).stores({
    vhsnd_weight_checks: `session_id, ward_id, ${SYNC_INDEXES}`,
    practice_completion: "[user_id+case_id], user_id",
  });

  database.version(9).stores({
    followup_events: `event_id, ward_id, case_id, ${SYNC_INDEXES}`,
  });

  database.version(10).stores({
    practice_completion: "[user_id+case_id], user_id",
    visit_followup_events: `event_id, followup_id, child_id, ward_id, actor_id, ${SYNC_INDEXES}`,
  });

  // Either side of the merge may already have installed version 10.
  database.version(11).stores({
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

  database.version(12).stores({
    households: `household_id, ward_id, migrant_flag, ${SYNC_INDEXES}`,
    household_location_updates: `event_id, household_id, ward_id, ${SYNC_INDEXES}`,
  });

  database.version(13).stores({
    pregnant_women: "id",
    lactating_mothers: "id",
  });
  if (encrypted) {
    database.use(fieldEncryptionMiddleware(Dexie.waitFor, () => ({
      account: activeAccount, key: database === db ? activeKey : null,
    })));
}
return database;
}

export const isOfflineDatabaseUnlocked = () => activeKey !== null;
export async function selectRememberedOfflineDatabase() {
  if (activeAccount) return;
  const remembered = await vault.state.get("active");
  if (!activeAccount && remembered?.name && db.name !== remembered.name) {
    db.close();
    db = configureDb(remembered.name, true);
  }
}

export async function unlockOfflineDatabase(session, { login = false } = {}) {
  const account = JSON.stringify([session.userId, session.scope, session.wardId ?? null, session.demoMode]);
  if (account === activeAccount && activeKey) return;
  const generation = login ? ++accountGeneration : accountGeneration;
  const legacy = configureDb(LEGACY_DB);
  let useLegacy = false;
  try {
    const owner = (await legacy.meta.get("cache_owner"))?.value;
    const [user, scope, ward, demoMode, marker] = await legacy.meta.bulkGet([
      "active_user_id", "active_scope", "active_ward_id", "active_demo_mode", "field_encryption_account",
    ]);
    const legacyAccount = owner
      ? JSON.stringify([owner.userId, owner.scope, owner.wardId ?? null, owner.demoMode])
      : JSON.stringify([user?.value, scope?.value, ward?.value || null, demoMode?.value]);
    useLegacy = marker ? marker.value === account : legacyAccount === account;
  } finally {
    legacy.close();
  }
  const name = useLegacy ? LEGACY_DB : `NanhaKadamDB:${account}`;
  const raw = configureDb(name);
  let stored;
  try {
    await raw.open();
    stored = await vault.accountKeys.get(account);
    const encryptionMarker = await raw.meta.get("field_encryption_account");
    if (!stored && !encryptionMarker && (login || useLegacy)) {
      const newKey = await generateFieldKey();
      stored = await vault.transaction("rw", vault.accountKeys, async () => {
        const existing = await vault.accountKeys.get(account);
        if (existing) return existing;
        const record = { account, cryptoKey: newKey };
        await vault.accountKeys.add(record);
        return record;
      });
    }
    if (!stored) throw new Error("Offline account key is unavailable");
    const stores = raw.tables.filter((table) => isProtectedStore(table.name));
    await raw.transaction("rw", stores, async () => {
      const marker = await raw.meta.get("field_encryption_account");
      if (marker) {
        if (marker.value !== account) throw new Error("Offline account mismatch");
        return;
      }
      for (const table of stores) {
        const rows = await table.toArray();
        if (!rows.length) continue;
        const encrypted = await Dexie.waitFor(Promise.all(rows.map((row) =>
          transformRecord(table.name, row, stored.cryptoKey, account, encryptText),
        )));
        await table.bulkPut(encrypted);
      }
      await raw.meta.put({ key: "field_encryption_account", value: account });
    });
  } finally {
    raw.close();
  }
  if (generation !== accountGeneration) throw new Error("Offline account changed");
  if (activeAccount === account && activeKey) return;
  db.close();
  db = configureDb(name, true);
  activeAccount = account;
  activeKey = stored.cryptoKey;
  await vault.state.put({ key: "active", name });
}

export async function lockOfflineDatabase({ forget = true } = {}) {
  accountGeneration += 1;
  const previousName = db.name;
  activeAccount = null;
  activeKey = null;
  db.close();
  db = configureDb(forget ? LEGACY_DB : previousName, true);
  if (forget) await vault.state.delete("active");
}

export async function migrateMaternalLocalStorage(storage = globalThis.localStorage) {
  if (!activeAccount || !activeKey || !storage) return;
  const account = activeAccount;
  const database = db;
  const [userId, scope, wardId, demoMode] = JSON.parse(account);
  const legacyOwner = database.name === LEGACY_DB;
  for (const [storageKey, store] of [
    ["nk_pregnant_women_v1", "pregnant_women"], ["nk_lactating_mothers_v1", "lactating_mothers"],
  ]) {
    const raw = storage.getItem(storageKey);
    if (!raw) continue;
    let payload;
    try { payload = JSON.parse(raw); } catch { continue; }
    const owner = payload?.owner;
    const rows = Array.isArray(payload) ? payload : payload?.records;
    const owned = owner
      ? owner.userId === userId && owner.scope === scope && (owner.wardId ?? null) === wardId
        && owner.demoMode === demoMode
      : legacyOwner && scope === "AWW" && rows?.every((row) => row?.ward_id === wardId);
    if (!owned || !Array.isArray(rows) || !rows.length || rows.some((row) =>
      !row || typeof row.id !== "string" || (scope === "AWW" && row.ward_id !== wardId))) continue;
    const table = database.table(store);
    await database.transaction("rw", table, async () => {
      const existing = await table.bulkGet(rows.map((row) => row.id));
      for (const [index, row] of rows.entries()) {
        if (existing[index] && JSON.stringify(existing[index]) !== JSON.stringify(row)) {
          throw new Error("Maternal migration encountered a conflicting record");
        }
      }
      await table.bulkPut(rows);
      const verified = await table.bulkGet(rows.map((row) => row.id));
      if (verified.some((row, index) => JSON.stringify(row) !== JSON.stringify(rows[index]))) {
        throw new Error("Maternal migration verification failed");
      }
    });
    if (activeAccount === account && storage.getItem(storageKey) === raw) storage.removeItem(storageKey);
  }
}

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
