import guidelineKb from "../../../content/guideline_kb.json" with { type: "json" };
import Dexie from "dexie";
import { db, ensureDbReady, resolveLastWriteWins, schemaVersion } from "./dexie.js";

const SEED_DATA_REVISION = "2026-12-08-who-orig-v3";

const KB_SEED_ROWS = (guidelineKb || []).map((row) => ({
  ...row,
  snippet_id: row.snippet_id || row.chunk_id,
}));

const SEED_TABLES = [
  "village",
  "ward",
  "users",
  "facility",
  "households",
  "household_location_updates",
  "children",
  "measurements",
  "measurement_audit",
  "attendance",
  "thr",
  "thr_stock",
  "thr_stock_ledger",
  "thr_callbacks",
  "illness",
  "immunisation",
  "visits",
  "asha_notes",
  "alerts",
  "actions",
  "referrals",
  "centre_day",
  "risk",
  "risk_reasons",
  "training_progress",
  "vhsnd_session",
  "vhsnd_weight_checks",
  "followup_events",
  "visit_followup_events",
  "supply_reports",
  "counselling_plays",
  "visit_plan",
  "maternal_beneficiaries",
];

const PRACTICE_TABLES = [
  "practice_children",
  "practice_measurements",
  "practice_actions",
  "practice_progress",
];

/**
 * Resolve the seed bundle path for an AWW ward or the supervisor sector view.
 */
export function getSeedBundleUrl({ scope = "AWW", wardId = "ward_3" } = {}) {
  if (scope === "MUKHYA_SEVIKA") {
    return "/seeds/supervisor_sector.json";
  }
  return `/seeds/${wardId}.json`;
}

/**
 * Clear all operational, reference, and sync_queue tables in NanhaKadamDB.
 */
export async function clearAllAppTables() {
  const allStores = [...SEED_TABLES, ...PRACTICE_TABLES, "practice_completion", "kb_snippets", "sync_queue"];
  await db.transaction("rw", allStores.map((name) => db.table(name)), async () => {
    for (const name of allStores) {
      await db.table(name).clear();
    }
  });
}

/**
 * Fetch a pre-generated JSON seed bundle and load it into IndexedDB.
 */
export async function loadSeedBundle({
  scope = "AWW",
  wardId = "ward_3",
  userId = null,
  token = null,
  demoMode = null,
  offlineAccess = null,
  clearPending = false,
} = {}) {
  await ensureDbReady();
  const url = getSeedBundleUrl({ scope, wardId });
  const response = await fetch(url, { cache: "no-store" });
  if (!response.ok) {
    throw new Error(`Failed to fetch seed bundle ${url}: ${response.status}`);
  }
  const bundle = await response.json();
  const tables = bundle.tables || {};

  const writeStores = [...SEED_TABLES, ...PRACTICE_TABLES, "practice_completion", "kb_snippets", "sync_queue", "meta"];
  await db.transaction("rw", writeStores.map((name) => db.table(name)), async () => {
    const pending = clearPending ? [] : await db.sync_queue.where("status").anyOf("PENDING", "CONFLICT").toArray();
    const restore = new Map();
    function remember(table, key, record) {
      if (!restore.has(table)) restore.set(table, new Map());
      const records = restore.get(table);
      const encoded = JSON.stringify(key);
      records.set(encoded, resolveLastWriteWins(records.get(encoded), record));
    }
    for (const item of pending) {
      if (item.status === "CONFLICT" && (["thr_stock_ledger", "thr_pickups", "thr_callbacks"].includes(item.table)
        || (item.table === "followup_events" && item.payload?.kind === "PICKUP_CONFIRMED"))) continue;
      if (item.local_records) {
        if (scope === "AWW" && item.ward_id !== wardId) continue;
        for (const [name, rows] of Object.entries(item.local_records)) {
          if (!SEED_TABLES.includes(name)) continue;
          const store = db.table(name);
          for (const row of rows) {
            const key = Dexie.getByKeyPath(row, store.schema.primKey.keyPath);
            remember(name, key, (await store.get(key)) ?? row);
          }
        }
        continue;
      }
      if (!item.payload || !SEED_TABLES.includes(item.table)) continue;
      const child = item.payload.child_id ? await db.children.get(item.payload.child_id) : null;
      const recordWard = item.ward_id || child?.ward_id || item.payload.ward_id;
      const store = db.table(item.table);
      const key = Dexie.getByKeyPath(item.payload, store.schema.primKey.keyPath);
      const local = key != null && (!Array.isArray(key) || key.every((part) => part != null))
        ? await store.get(key)
        : null;
      const record = local ?? item.payload;
      const audit = item.table === "measurements" && item.payload.meas_id
        ? (await db.measurement_audit.get(item.payload.meas_id)) ?? item.local_audit
        : null;
      await db.sync_queue.put({ ...item, ward_id: recordWard, local_audit: audit });
      if (scope === "AWW" && recordWard !== wardId) continue;
      if (key == null || (Array.isArray(key) && key.some((part) => part == null))) continue;
      remember(item.table, key, record);
      if (audit) {
        if (!restore.has("measurement_audit")) restore.set("measurement_audit", new Map());
        restore.get("measurement_audit").set(audit.meas_id, audit);
      }
    }
    for (const name of SEED_TABLES) {
      await db.table(name).clear();
      let rows = tables[name];
      if (demoMode === false) {
        if (name === "thr_stock_ledger" || name === "thr_callbacks") rows = [];
        if (name === "thr") rows = rows?.filter((row) => !row.stock_ledger_id);
      }
      if (Array.isArray(rows) && rows.length > 0) {
        await db.table(name).bulkPut(rows);
      }
      if (restore.has(name)) {
        await db.table(name).bulkPut([...restore.get(name).values()]);
      }
    }
    await db.kb_snippets.clear();
    if (KB_SEED_ROWS.length > 0) {
      await db.kb_snippets.bulkPut(KB_SEED_ROWS);
    }
    for (const pName of PRACTICE_TABLES) {
      await db.table(pName).clear();
    }
    if (clearPending) {
      await db.sync_queue.clear();
      await db.practice_completion.clear();
    }
    await db.meta.bulkDelete(["auth_token", "offline_access", "last_sync_at", "cache_owner", `ward_audit_${userId}`, "ward_audit_demo_dq", "ward_heatmap_revision"]);
    await db.meta.bulkPut([
      { key: "schema_version", value: bundle.schema_version ?? schemaVersion },
      { key: "active_scope", value: scope },
      { key: "active_ward_id", value: wardId ?? "" },
      { key: "active_user_id", value: userId || "" },
      { key: "active_demo_mode", value: demoMode },
      { key: "seed_revision", value: SEED_DATA_REVISION },
      { key: "seeded_at", value: new Date().toISOString() },
    ]);
    if (token && userId) {
      await db.meta.put({ key: "auth_token", value: { userId, token } });
    }
    if (userId && typeof demoMode === "boolean") {
      await db.meta.put({ key: "cache_owner", value: { userId, scope, wardId, demoMode } });
    }
    if (offlineAccess) {
      await db.meta.put({ key: "offline_access", value: offlineAccess });
    }
  });

  return {
    scope: bundle.scope ?? scope,
    wardId: bundle.ward_id ?? wardId,
    userId: userId || null,
    childCount: (tables.children || []).length,
  };
}

/**
 * Seed NanhaKadamDB on first launch if no children are present yet.
 */
export async function ensureKbSeeded() {
  await ensureDbReady();
  const cnt = await db.kb_snippets.count();
  if (cnt === 0 && KB_SEED_ROWS.length > 0) {
    await db.kb_snippets.bulkPut(KB_SEED_ROWS);
  }
}

// Remove the previous heatmap examples from demo caches without replacing local records.
export async function restoreExistingWardAuditData(session) {
  if (!session?.demoMode || session.scope !== "MUKHYA_SEVIKA") return;
  const [revision, demoDq] = await db.meta.bulkGet(["ward_heatmap_revision", "ward_audit_demo_dq"]);
  if (revision?.value !== 1 && !demoDq?.value?.some((row) => /^dq_audit_ward_[1-5]$/.test(row.dq_id))) return;

  let seed;
  try {
    const response = await fetch(getSeedBundleUrl(session));
    if (!response.ok) return;
    seed = await response.json();
  } catch {
    return;
  }
  if (seed.ward_heatmap_revision || !seed.tables?.users || !seed.tables?.thr_stock) return;

  const samples = {
    visits: /^vis_audit_[1-5]_\d+$/,
    referrals: /^ref_recovery_sample_[1-5]_\d+$/,
    supply_reports: /^sup_demo_audit_[25]$/,
    vhsnd_session: /^vhs_audit_ward_[35]$/,
    vhsnd_weight_checks: /^vhs_audit_ward_[35]$/,
  };
  const stores = Object.keys(samples).map((name) => db.table(name));
  await db.transaction("rw", [...stores, db.meta, db.users, db.thr_stock, db.visit_followup_events, db.sync_queue], async () => {
    const owner = (await db.meta.get("cache_owner"))?.value;
    if (owner?.userId !== session.userId || !owner.demoMode) return;

    const pending = new Set((await db.sync_queue.where("status").anyOf("PENDING", "CONFLICT").toArray())
      .map((row) => `${row.table}:${row.record_id}`));
    for (const store of stores) {
      const key = store.schema.primKey.keyPath;
      const records = await store.filter((row) => samples[store.name].test(row[key]) && row.version === 1
        && !row.deleted_at && !pending.has(`${store.name}:${row[key]}`)).toArray();
      await store.bulkDelete(records.map((row) => row[key]));
    }

    const events = await db.visit_followup_events.toArray();
    const syntheticTasks = new Map([
      ["राशन और वजन की पुष्टि करें", ["2026-10-10", "2026-10-13", "परिवार से पुष्टि हुई।"]],
      ["गृह भेंट की पुष्टि करें", ["2026-10-08", "2026-10-12", "भेंट और परिवार से पुष्टि हुई।"]],
    ]);
    for (const assignment of events) {
      const synthetic = syntheticTasks.get(assignment.task);
      if (assignment.stage !== "ASSIGNED" || !synthetic || assignment.updated_at?.slice(0, 10) !== synthetic[0]
        || assignment.note !== "वार्ड समीक्षा में तय काम।") continue;
      const group = events.filter((event) => event.followup_id === assignment.followup_id);
      if (group.every((event) => event.version === 1 && !event.deleted_at && !pending.has(`visit_followup_events:${event.event_id}`)
        && (event === assignment || (event.stage === "CONFIRMED" && event.updated_at?.slice(0, 10) === synthetic[1]
          && event.note === synthetic[2])))) await db.visit_followup_events.bulkDelete(group.map((event) => event.event_id));
    }

    const oldSyncTimes = {
      ward_1: ["2026-10-15T06:16:00", "2026-10-15T06:17:00"],
      ward_2: ["2026-10-15T06:19:00"],
      ward_3: ["2026-10-15T06:21:00", "2026-10-15T06:23:00"],
      ward_4: ["2026-10-13T06:15:00", "2026-10-15T06:23:00"],
      ward_5: ["2026-10-11T05:30:00", "2026-10-15T06:15:00"],
    };
    for (const worker of seed.tables.users.filter((row) => row.role === "AWW")) {
      const row = await db.users.get(worker.user_id);
      if (oldSyncTimes[worker.ward_id]?.includes(row?.last_sync_at?.slice(0, 19))) {
        await db.users.update(worker.user_id, { name: worker.name, name_hi: worker.name_hi, last_sync_at: worker.last_sync_at });
      }
    }
    for (const stock of seed.tables.thr_stock.filter((row) => row.month === "2026-10" && ["ward_2", "ward_5"].includes(row.ward_id))) {
      const key = [stock.ward_id, stock.month];
      const saved = await db.thr_stock.get(key);
      if (saved?.stockout_flag === true && saved.stockout_days === Number(stock.ward_id.at(-1))) {
        await db.thr_stock.update(key, { stockout_flag: stock.stockout_flag, stockout_days: stock.stockout_days });
      }
    }
    await db.meta.bulkDelete(["ward_audit_demo_dq", "ward_heatmap_revision", `ward_audit_${session.userId}`]);
  });
}

export async function seedIfEmpty(options = { scope: "AWW", wardId: "ward_3" }) {
  await ensureDbReady();
  const existingCount = await db.children.count();
  const activeScope = await db.meta.get("active_scope");
  const seedRev = await db.meta.get("seed_revision");
  if (existingCount > 0 && activeScope?.value && seedRev?.value === SEED_DATA_REVISION) {
    await ensureKbSeeded();
    return {
      alreadySeeded: true,
      scope: activeScope.value,
      wardId: (await db.meta.get("active_ward_id"))?.value || null,
      childCount: existingCount,
    };
  }
  const activeWard = (await db.meta.get("active_ward_id"))?.value;
  const activeUser = (await db.meta.get("active_user_id"))?.value;
  const target =
    existingCount > 0 && activeScope?.value
      ? {
          scope: activeScope.value,
          wardId: activeWard || options.wardId || "ward_3",
          userId: activeUser || options.userId || null,
        }
      : options;
  const result = await loadSeedBundle(target);
  return { alreadySeeded: false, ...result };
}

/**
 * One-tap offline Demo Reset: clears local changes and restores the clean seed bundle.
 */
export async function resetDemoData(options) {
  await ensureDbReady();
  let target = options;
  if (!target) {
    const scope = (await db.meta.get("active_scope"))?.value || "AWW";
    const wardId = (await db.meta.get("active_ward_id"))?.value || "ward_3";
    const userId = (await db.meta.get("active_user_id"))?.value || null;
    target = { scope, wardId, userId };
  }
  return loadSeedBundle({ ...target, clearPending: true });
}
