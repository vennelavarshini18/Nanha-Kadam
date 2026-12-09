import { db, resolveLastWriteWins } from "../db/dexie.js";
import { t } from "./i18n.js";
import { importOfflineAccess, verifyOfflineAccess } from "./offlineAccess.js";
import { parseHindiVoiceUtterance } from "./riskEngine.js";

const SYNCABLE_TABLES = new Set([
  "households",
  "thr_stock_ledger",
  "thr_callbacks",
  "household_location_updates",
  "children",
  "measurements",
  "attendance",
  "illness",
  "immunisation",
  "visits",
  "asha_notes",
  "actions",
  "referrals",
  "vhsnd_session",
  "vhsnd_weight_checks",
  "followup_events",
  "supply_reports",
  "practice_case",
  "counselling_plays",
  "visit_followup_events",
]);
const COMMAND_TABLES = new Set(["child_onboarding", "child_enrollment_updates", "thr_pickups"]);
const canUpload = (table) => SYNCABLE_TABLES.has(table) || COMMAND_TABLES.has(table);

export const API_BASE = (import.meta.env?.VITE_API_BASE_URL || "").trim().replace(/\/+$/, "");

export function apiUrl(path) {
  return `${API_BASE}${path}`;
}

function normalizeUuid36(val) {
  if (typeof val === "string") {
    if (val.length === 36) return val;
    if (val.startsWith("cli_") && val.length === 40) return val.slice(4);
  }
  return typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : "00000000-0000-4000-8000-000000000000";
}

export function resolveUserId(session) {
  return session?.userId || null;
}

export function sessionFromProfile(profile) {
  if (!profile?.user_id || typeof profile.demo_mode !== "boolean") {
    throw new Error("Invalid account profile");
  }
  if (profile.role === "AWW" && profile.ward_id) {
    return { scope: "AWW", wardId: profile.ward_id, userId: profile.user_id, demoMode: profile.demo_mode };
  }
  if (profile.role === "MUKHYA_SEVIKA" || profile.role === "ADMIN") {
    return { scope: "MUKHYA_SEVIKA", wardId: null, userId: profile.user_id, demoMode: profile.demo_mode };
  }
  throw new Error("Invalid account role or ward");
}

export async function getAuthToken(session) {
  const userId = resolveUserId(session);
  const cached = (await db.meta.get("auth_token"))?.value;
  if (userId && cached?.userId === userId && cached.token) {
    return cached.token;
  }
  throw new Error("Sign in required");
}

async function rejectAuthToken(token, response) {
  // API expiry ends syncing, while an explicit rejection also ends offline access.
  const error = await response.json().catch(() => null);
  const revoked = error?.detail !== "Session expired";
  await db.transaction("rw", db.meta, async () => {
    const current = (await db.meta.get("auth_token"))?.value;
    if (current?.token !== token) return;
    await db.meta.delete("auth_token");
    if (revoked) await db.meta.delete("offline_access");
  });
  return revoked;
}

async function matchesCachedAccount(session, allowMissingDemoMode = false) {
  const [user, scope, ward, demoMode] = await db.meta.bulkGet([
    "active_user_id", "active_scope", "active_ward_id", "active_demo_mode",
  ]);
  return user?.value === session.userId && scope?.value === session.scope
    && (ward?.value || null) === session.wardId
    && (demoMode?.value === session.demoMode || (allowMissingDemoMode && !demoMode));
}

export async function saveSessionForCachedAccount(session, token, offlineAccess) {
  return db.transaction("rw", db.meta, async () => {
    const owner = (await db.meta.get("cache_owner"))?.value;
    const { userId, scope, wardId, demoMode } = session;
    const matches = owner
      ? owner.userId === userId && owner.scope === scope && owner.wardId === wardId && owner.demoMode === demoMode
      : await matchesCachedAccount(session);
    if (!matches) return false;
    await db.meta.bulkPut([
      { key: "cache_owner", value: { userId, scope, wardId, demoMode } },
      { key: "active_user_id", value: userId },
      { key: "active_scope", value: scope },
      { key: "active_ward_id", value: wardId ?? "" },
      { key: "active_demo_mode", value: demoMode },
      { key: "auth_token", value: { userId, token } },
      { key: "offline_access", value: offlineAccess },
    ]);
    return true;
  });
}

export async function clearLocalSession() {
  const activeKeys = ["active_user_id", "active_scope", "active_ward_id", "active_demo_mode"];
  await db.transaction("rw", db.meta, async () => {
    const [user, scope, ward, demoMode] = await db.meta.bulkGet(activeKeys);
    if (user?.value && scope?.value && typeof demoMode?.value === "boolean") {
      await db.meta.put({
        key: "cache_owner",
        value: { userId: user.value, scope: scope.value, wardId: ward?.value || null, demoMode: demoMode.value },
      });
    }
    await db.meta.bulkDelete([...activeKeys, "auth_token", "offline_access"]);
  });
}

export async function restoreOfflineSession() {
  const cached = (await db.meta.get("offline_access"))?.value;
  const claims = await verifyOfflineAccess(cached);
  if (!claims) return null;
  const session = sessionFromProfile(claims);
  return db.transaction("r", db.meta, async () => {
    const current = (await db.meta.get("offline_access"))?.value;
    if (current?.grant !== cached.grant || !await matchesCachedAccount(session)) return null;
    return { ...session, offlineUntil: claims.exp * 1000 };
  });
}

export async function restoreAuthenticatedSession() {
  const cached = (await db.meta.get("auth_token"))?.value;
  if (!navigator.onLine || !cached?.token) return restoreOfflineSession();
  let response;
  try {
    response = await fetch(apiUrl("/api/v1/auth/session"), {
      headers: { Authorization: `Bearer ${cached.token}` },
      cache: "no-store",
    });
  } catch {
    return restoreOfflineSession();
  }
  if (response.status === 401 && await rejectAuthToken(cached.token, response)) return null;
  if (!response.ok) return restoreOfflineSession();
  const profile = await response.json();
  const session = sessionFromProfile(profile);
  const offlineAccess = await importOfflineAccess(profile.offline_access);
  const claims = await verifyOfflineAccess(offlineAccess);
  return db.transaction("rw", db.meta, async () => {
    const current = (await db.meta.get("auth_token"))?.value;
    if (current?.token !== cached.token || current.userId !== session.userId
      || !await matchesCachedAccount(session, true)) return null;
    await db.meta.bulkPut([
      { key: "active_demo_mode", value: session.demoMode },
      { key: "offline_access", value: offlineAccess },
    ]);
    return { ...session, offlineUntil: claims ? claims.exp * 1000 : null };
  });
}

async function mergeCompoundRecords(table, incoming, legacyId, keyField) {
  const keyFor = (row) => [row.child_id, row[keyField]];
  const ids = incoming.map((row) => row[legacyId]).filter(Boolean);
  const [byLegacyId, atDestination] = await Promise.all([
    ids.length ? table.where(legacyId).anyOf(ids).toArray() : [],
    table.bulkGet(incoming.map(keyFor)),
  ]);
  const localById = new Map(byLegacyId.map((row) => [row[legacyId], row]));
  const replacedKeys = [];
  const writes = [];
  for (const [index, row] of incoming.entries()) {
    const previous = localById.get(row[legacyId]);
    if (resolveLastWriteWins(previous, row) !== row || resolveLastWriteWins(atDestination[index], row) !== row) {
      continue;
    }
    if (previous && (previous.child_id !== row.child_id || previous[keyField] !== row[keyField])) {
      replacedKeys.push(keyFor(previous));
    }
    writes.push(row);
  }
  // Remove moves together before inserting, so swapped compound keys cannot violate the unique index.
  await table.bulkDelete(replacedKeys);
  await table.bulkPut(writes);
}

let syncTail = Promise.resolve();

function belongsToSyncSession(row, session) {
  if (!session || !canUpload(row.table)) return false;
  if (row.table === "practice_case") return row.payload?.user_id === resolveUserId(session);
  if (row.table === "visit_followup_events") return row.payload?.actor_id === resolveUserId(session);
  if (row.table === "supply_reports" && row.payload?.status === "ESCALATED") {
    return session.scope === "MUKHYA_SEVIKA" && row.payload.reported_by === resolveUserId(session);
  }
  if (row.table === "thr_callbacks" && session.scope !== "MUKHYA_SEVIKA") return false;
  const ward = row.ward_id || row.payload?.ward_id;
  return session.scope !== "AWW" || !ward || ward === session.wardId;
}

export async function syncQueueCounts(session) {
  const [rows, practice] = await Promise.all([
    db.sync_queue.where("status").anyOf("PENDING", "CONFLICT").toArray(),
    pendingPracticeCompletions(session),
  ]);
  const queued = rows.filter((row) => belongsToSyncSession(row, session));
  const practiceConflicts = practice.filter((row) => row.sync_status === "CONFLICT").length;
  const queuedPending = queued.filter((row) => row.status === "PENDING").length;
  return { pending: queuedPending + practice.length - practiceConflicts, conflicts: queued.length - queuedPending + practiceConflicts };
}

function pendingPracticeCompletions(session) {
  return session?.scope === "AWW" && resolveUserId(session)
    ? db.practice_completion.where("user_id").equals(resolveUserId(session)).toArray()
    : [];
}

/** Automatic sync submits new changes. Workers can explicitly retry rejected changes as saved. */
export function syncNow(session, { retryConflicts = false } = {}) {
  const task = syncTail.then(() => navigator.locks
    ? navigator.locks.request("nanha-kadam-sync", () => runSync(session, retryConflicts))
    : runSync(session, retryConflicts));
  syncTail = task.catch(() => {});
  return task;
}

async function runSync(session, retryConflicts) {
  const lang = document.documentElement.lang === "en" ? "en" : "hi";
  const msg = (hi, en) => (lang === "en" ? en : hi);
  const authRequired = (accepted, accessRevoked = false) => ({
    ok: false,
    authRequired: true,
    accessRevoked,
    accepted,
    message: msg("सिंक करने के लिए फिर से लॉगिन करें।", "Sign in again to sync your records."),
  });

  if (!navigator.onLine) {
    return {
      ok: false,
      offline: true,
      accepted: 0,
      message: t("offlineBanner", lang),
    };
  }

  const retryStatuses = retryConflicts ? ["PENDING", "CONFLICT"] : ["PENDING"];
  const pendingRows = await db.sync_queue.where("status").anyOf(retryStatuses).toArray();
  const practiceRows = (await pendingPracticeCompletions(session))
    .filter((row) => retryConflicts || row.sync_status !== "CONFLICT");
  const seedAtStart = (await db.meta.get("seeded_at"))?.value;
  const validRows = pendingRows.filter((row) => belongsToSyncSession(row, session));
  const nonSyncableIds = pendingRows
    .filter((r) => r.status === "PENDING" && !canUpload(r.table))
    .map((r) => r.queue_id);

  // Clean up any unsupported non-syncable local rows so the pending badge stays accurate
  if (nonSyncableIds.length > 0) {
    await db.sync_queue.bulkDelete(nonSyncableIds);
  }

  let token;
  try {
    token = await getAuthToken(session);
  } catch {
    return authRequired(0);
  }

  let accepted = 0;
  const databaseUnavailable = () => ({
    ok: false,
    accepted,
    message: msg(
      "सर्वर का डेटाबेस अभी उपलब्ध नहीं है। आपके रिकॉर्ड इस डिवाइस पर सुरक्षित हैं। फिर से सिंक करें।",
      "The server database is temporarily unavailable. Your records are saved on this device. Try syncing again.",
    ),
  });
  try {
    if (validRows.length > 0 || practiceRows.length > 0) {
      const order = { child_onboarding: -2, vhsnd_session: -1, thr_stock_ledger: -1, thr_pickups: 0, thr_callbacks: 2, vhsnd_weight_checks: 1, followup_events: 2, child_enrollment_updates: 3 };
      // Batch sessions precede their measurements, and verification references those measurements.
      validRows.sort((a, b) =>
        (order[a.table] ?? 0) - (order[b.table] ?? 0) ||
        String(a.updated_at).localeCompare(String(b.updated_at)) ||
        a.version - b.version,
      );
      const records = validRows.map((r) => ({
        table: r.table,
        client_uuid: normalizeUuid36(r.client_uuid),
        updated_at: r.updated_at || r.created_at || new Date().toISOString(),
        version: r.version || 1,
        deleted_at: r.deleted_at || null,
        payload: COMMAND_TABLES.has(r.table) || r.table === "household_location_updates" ? r.payload : {
          ...(r.payload || {}),
          client_uuid: normalizeUuid36(r.client_uuid),
        },
      }));
      records.push(...practiceRows.map((row) => ({
        table: "practice_case",
        client_uuid: row.client_uuid,
        updated_at: row.updated_at,
        version: row.version,
        payload: { case_id: row.case_id, passed: true },
      })));

      const pushRes = await fetch(apiUrl("/api/v1/sync/push"), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ device_id: "pwa_device_1", records }),
      });

      if (pushRes.status === 401) {
        return authRequired(0, await rejectAuthToken(token, pushRes));
      }
      if (pushRes.status === 503) return databaseUnavailable();

      if (!pushRes.ok) {
        return {
          ok: false,
          accepted,
          message: msg(
            `सर्वर रिकॉर्ड अपलोड नहीं कर सका (HTTP ${pushRes.status})। फिर से सिंक करें।`,
            `The server could not upload your records (HTTP ${pushRes.status}). Try syncing again.`,
          ),
        };
      }

      const pushData = await pushRes.json();
      accepted = Number(pushData.accepted ?? 0);
      const conflictSet = new Set(pushData.conflicts || []);
      const rejectedIndices = Array.isArray(pushData.rejected_indices) ? new Set(pushData.rejected_indices) : null;
      const wasRejected = (index) => rejectedIndices
        ? rejectedIndices.has(index)
        : conflictSet.has(records[index].client_uuid);

      const nowIso = new Date().toISOString();
      const updatedQueue = validRows.map((row, index) => ({
        ...row,
        status: wasRejected(index) ? "CONFLICT" : "SYNCED",
        synced_at: wasRejected(index) ? null : nowIso,
        rejection_reason: wasRejected(index) ? pushData.rejection_reasons?.[index] || row.rejection_reason || null : null,
      }));
      const rejectedMeasurements = new Map((pushData.rejected_measurements || []).map((record) => [
        record.payload.meas_id, {
          ...record.payload, client_uuid: record.client_uuid, version: record.version,
          updated_at: record.updated_at, deleted_at: record.deleted_at ?? null,
        },
      ]));
      await db.transaction("rw", db.sync_queue, db.practice_completion, db.measurements,
        db.thr, db.thr_stock_ledger, db.thr_callbacks, db.visit_followup_events, async () => {
        for (const row of updatedQueue) {
          const current = await db.sync_queue.get(row.queue_id);
          if (current?.version === row.version && current?.updated_at === row.updated_at && current.status !== "SUPERSEDED") {
            await db.sync_queue.update(row.queue_id, {
              status: row.status, synced_at: row.synced_at, rejection_reason: row.rejection_reason,
              ...(row.status === "SYNCED" && row.local_records ? {
                local_records: null, previous_records: null, payload: row.table === "followup_events" ? row.payload : null,
              } : {}),
            });
            if (row.status === "CONFLICT" && (["thr_stock_ledger", "thr_pickups", "thr_callbacks"].includes(row.table)
              || (row.table === "followup_events" && row.payload?.kind === "PICKUP_CONFIRMED"))) {
              for (const [name, records] of Object.entries(row.local_records || {})) {
                const table = db.table(name);
                for (const [index, optimistic] of records.entries()) {
                  const key = name === "thr" ? [optimistic.child_id, optimistic.period]
                    : optimistic.id || optimistic.event_id;
                  const current = await table.get(key);
                  const stamp = name === "thr" ? "pickup_recorded_at" : "updated_at";
                  if (current?.[stamp] !== optimistic[stamp]) continue;
                  const previous = row.previous_records?.[name]?.[index];
                  if (previous) await table.put(previous);
                  else await table.delete(key);
                }
              }
            }
            if (row.status === "CONFLICT" &&
              (row.payload?.correction_base_version != null || row.payload?.deletion_base_version != null)) {
              const server = rejectedMeasurements.get(row.record_id);
              const local = server && await db.measurements.get(row.record_id);
              if (local?.version === row.version && local?.updated_at === row.updated_at) {
                await db.measurements.put(server);
              }
            }
          }
        }
        for (const [index, row] of practiceRows.entries()) {
          const key = [row.user_id, row.case_id];
          const current = await db.practice_completion.get(key);
          if (current?.client_uuid !== row.client_uuid) continue;
          if (wasRejected(validRows.length + index)) {
            await db.practice_completion.update(key, {
              sync_status: "CONFLICT",
              rejection_reason: pushData.rejection_reasons?.[validRows.length + index] || current.rejection_reason || null,
            });
          } else {
            await db.practice_completion.delete(key);
          }
        }
      });
    }

    const lastSync = (await db.meta.get("last_sync_at"))?.value;
    const pullUrl = lastSync
      ? `/api/v1/sync/pull?since=${encodeURIComponent(lastSync)}`
      : "/api/v1/sync/pull";
    const pullRes = await fetch(apiUrl(pullUrl), {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (pullRes.status === 401) {
      return authRequired(accepted, await rejectAuthToken(token, pullRes));
    }
    if (pullRes.status === 503) return databaseUnavailable();
    if (pullRes.ok) {
      const pullData = await pullRes.json();
      const grouped = new Map();
      for (const rec of pullData.records || []) {
        if (SYNCABLE_TABLES.has(rec.table) && rec.payload) {
          if (!grouped.has(rec.table)) grouped.set(rec.table, []);
          grouped.get(rec.table).push({
            ...rec.payload,
            client_uuid: rec.client_uuid,
            updated_at: rec.updated_at,
            version: rec.version,
            deleted_at: rec.deleted_at ?? null,
          });
        }
      }

      const serverTs = pullData.server_ts;
      const touchedStores = [...grouped.keys()].map((name) => db.table(name));
      const rationUpdates = pullData.ration_updates || [];
      if (rationUpdates.length) touchedStores.push(db.thr);
      const applied = await db.transaction("rw", [...touchedStores, db.meta], async () => {
        if ((await db.meta.get("seeded_at"))?.value !== seedAtStart) return false;
        if ((await db.meta.get("active_user_id"))?.value !== resolveUserId(session)) return false;
        for (const [tableName, incomingList] of grouped.entries()) {
          const tbl = db.table(tableName);
          if (tableName === "households") {
            const existing = await tbl.bulkGet(incomingList.map((row) => row.household_id));
            await tbl.bulkPut(incomingList.map((row, index) => resolveLastWriteWins(existing[index], row)));
            continue;
          }
          if (tableName === "attendance" || tableName === "immunisation") {
            await (tableName === "attendance"
              ? mergeCompoundRecords(tbl, incomingList, "attendance_id", "date")
              : mergeCompoundRecords(tbl, incomingList, "imm_id", "vaccine"));
            continue;
          }
          const uuids = incomingList.map((r) => r.client_uuid).filter(Boolean);
          const existingRows = uuids.length > 0 ? await tbl.where("client_uuid").anyOf(uuids).toArray() : [];
          const existingByUuid = new Map(existingRows.map((r) => [r.client_uuid, r]));
          const winners = incomingList.map((incoming) => {
            const local = existingByUuid.get(incoming.client_uuid);
            if (tableName === "thr_stock_ledger" || (tableName === "thr_callbacks" && local?.version === incoming.version)) {
              return incoming;
            }
            return resolveLastWriteWins(local, incoming);
          });
          if (tableName === "supply_reports") {
            // The direct endpoint used a different primary key for the same legacy upload.
            const replacements = winners.flatMap((winner) => {
              const local = existingByUuid.get(winner.client_uuid);
              return local && local.report_id !== winner.report_id ? [local.report_id] : [];
            });
            if (row.status === "CONFLICT" && row.payload?.correction_base_version != null) {
              const server = rejectedMeasurements.get(row.record_id);
              const local = server && await db.measurements.get(row.record_id);
              if (local?.version === row.version && local?.updated_at === row.updated_at) {
                // The rejected draft stays in the outbox for review; the chart shows the server reading.
                await db.measurements.put(server);
              }
            }
            await tbl.bulkDelete(replacements);
          }
          await tbl.bulkPut(winners);
        }
        if (rationUpdates.length) await db.thr.bulkPut(rationUpdates);
        if (serverTs) await db.meta.put({ key: "last_sync_at", value: serverTs });
        return true;
      });
      if (!applied) return { ok: false, accepted };
      const remaining = await syncQueueCounts(session);
      return {
        ok: true,
        accepted,
        lastSyncAt: serverTs,
        message: remaining.conflicts
          ? msg(
              `${accepted} सिंक हुए। ${remaining.conflicts} बदलाव सिंक नहीं हुए।`,
              `${accepted} synced. ${remaining.conflicts} couldn’t sync.`,
            )
          : accepted > 0
            ? msg(`${accepted} रिकॉर्ड सिंक हो गए।`, `${accepted} records synced.`)
            : remaining.pending
              ? msg("कुछ रिकॉर्ड सिंक होने बाकी हैं।", "Some records are still waiting to sync.")
              : msg("सभी रिकॉर्ड सिंक हैं।", "All records are synced."),
      };
    }

    return {
      ok: false,
      accepted,
      message: msg("सर्वर से रिकॉर्ड नहीं मिले। फिर से सिंक करें।", "Could not pull server records. Try syncing again."),
    };
  } catch {
    return {
      ok: false,
      offline: false,
      accepted,
      message: msg(
        "सर्वर से संपर्क नहीं हो सका — आपका डेटा डिवाइस में सुरक्षित है।",
        "Could not reach server — your data is safe on this device.",
      ),
    };
  }
}

/**
 * Build Part 3 Hindi clarification prompt when weight is unclear or triggers L0 jump bounds.
 */
export function buildVoiceClarificationHi({ extracted = {}, unclearFields = [], prevWeightKg = null } = {}) {
  if (extracted?.clarification_hi) return extracted.clarification_hi;
  const wt = extracted?.weight_kg;
  const wtUnclear = unclearFields.includes("weight_kg") || wt == null;
  const wtJump =
    wt != null &&
    prevWeightKg != null &&
    Number.isFinite(Number(prevWeightKg)) &&
    (Number(wt) - Number(prevWeightKg) > 2.0 || Number(wt) - Number(prevWeightKg) < -1.5);
  if (!wtUnclear && !wtJump) return null;
  if (prevWeightKg != null && Number.isFinite(Number(prevWeightKg))) {
    return `वजन स्पष्ट नहीं है (पिछला वजन ${prevWeightKg} किलो था), कृपया वजन दोबारा बोलें या टाइप करें।`;
  }
  return "वजन स्पष्ट नहीं है, कृपया वजन दोबारा बोलें या टाइप करें।";
}

/**
 * Call backend /api/v1/voice/extract when online, falling back gracefully to local parser.
 */
export async function extractVoiceFields({ transcript, session, childRef = "", prevWeightKg = null }) {
  const localParsed = parseHindiVoiceUtterance(transcript);
  const computeUnclear = (obj) => {
    const unclear = [...(obj.unclear_fields || [])];
    if (obj.weight_kg == null && !unclear.includes("weight_kg")) unclear.push("weight_kg");
    if (obj.len_ht_cm == null && !unclear.includes("len_ht_cm")) unclear.push("len_ht_cm");
    return unclear;
  };

  if (typeof navigator === "undefined" || !navigator.onLine) {
    const unclear = computeUnclear(localParsed);
    return {
      source: "LOCAL",
      child_ref: childRef,
      ...localParsed,
      unclear_fields: unclear,
      clarification_hi: buildVoiceClarificationHi({
        extracted: localParsed,
        unclearFields: unclear,
        prevWeightKg,
      }),
    };
  }

  try {
    const token = await getAuthToken(session);
    const res = await fetch(apiUrl("/api/v1/voice/extract"), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        user_id: resolveUserId(session),
        transcript_hi: transcript,
        asr_conf: 0.9,
      }),
    });
    if (!res.ok) throw new Error(`Voice extract ${res.status}`);
    const data = await res.json();
    const unclear = computeUnclear(data);
    return {
      source: "SERVER",
      ...data,
      unclear_fields: unclear,
      clarification_hi: buildVoiceClarificationHi({
        extracted: data,
        unclearFields: unclear,
        prevWeightKg,
      }),
    };
  } catch {
    const unclear = computeUnclear(localParsed);
    return {
      source: "LOCAL",
      child_ref: childRef,
      ...localParsed,
      unclear_fields: unclear,
      clarification_hi: buildVoiceClarificationHi({
        extracted: localParsed,
        unclearFields: unclear,
        prevWeightKg,
      }),
    };
  }
}
