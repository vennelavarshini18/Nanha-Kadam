import { db, resolveLastWriteWins } from "../db/dexie.js";
import { t } from "./i18n.js";
import { importOfflineAccess, verifyOfflineAccess } from "./offlineAccess.js";
import { parseHindiVoiceUtterance } from "./riskEngine.js";

const SYNCABLE_TABLES = new Set([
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

export const API_BASE = (import.meta.env?.VITE_API_BASE_URL || "").replace(/\/$/, "");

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
    if (!await matchesCachedAccount(session)) return false;
    await db.meta.bulkPut([
      { key: "auth_token", value: { userId: session.userId, token } },
      { key: "offline_access", value: offlineAccess },
    ]);
    return true;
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

/** Serialize local sync triggers so reconnect, automatic sync and manual sync share the outbox. */
export function syncNow(session) {
  const task = syncTail.then(() => navigator.locks
    ? navigator.locks.request("nanha-kadam-sync", () => runSync(session))
    : runSync(session));
  syncTail = task.catch(() => {});
  return task;
}

async function runSync(session) {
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

  const pendingRows = await db.sync_queue.where("status").equals("PENDING").toArray();
  const practiceRows = session?.scope === "AWW"
    ? await db.practice_completion.where("user_id").equals(resolveUserId(session)).toArray()
    : [];
  const seedAtStart = (await db.meta.get("seeded_at"))?.value;
  const validRows = pendingRows.filter((r) => {
    if (!SYNCABLE_TABLES.has(r.table)) return false;
    if (r.table === "practice_case") return r.payload?.user_id === resolveUserId(session);
    if (r.table === "visit_followup_events") return r.payload?.actor_id === resolveUserId(session);
    const ward = r.ward_id || r.payload?.ward_id;
    return session?.scope !== "AWW" || !ward || ward === session.wardId;
  });
  const nonSyncableIds = pendingRows
    .filter((r) => !SYNCABLE_TABLES.has(r.table))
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

  try {
    let accepted = 0;
    if (validRows.length > 0 || practiceRows.length > 0) {
      const order = { vhsnd_session: -1, vhsnd_weight_checks: 1, followup_events: 2 };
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
        payload: {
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

      if (!pushRes.ok) {
        throw new Error(`Sync push failed (${pushRes.status})`);
      }

      const pushData = await pushRes.json();
      accepted = Number(pushData.accepted ?? 0);
      const conflictSet = new Set(pushData.conflicts || []);

      const nowIso = new Date().toISOString();
      const updatedQueue = validRows.map((r) => {
        const uuid = normalizeUuid36(r.client_uuid);
        return {
          ...r,
          status: conflictSet.has(uuid) ? "CONFLICT" : "SYNCED",
          synced_at: nowIso,
        };
      });
      await db.transaction("rw", db.sync_queue, db.practice_completion, async () => {
        for (const row of updatedQueue) {
          const current = await db.sync_queue.get(row.queue_id);
          if (current?.version === row.version && current?.updated_at === row.updated_at) {
            await db.sync_queue.update(row.queue_id, { status: row.status, synced_at: row.synced_at });
          }
        }
        for (const row of practiceRows) {
          const key = [row.user_id, row.case_id];
          const current = await db.practice_completion.get(key);
          if (current?.client_uuid === row.client_uuid && !conflictSet.has(row.client_uuid)) {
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
      const applied = await db.transaction("rw", [...touchedStores, db.meta], async () => {
        if ((await db.meta.get("seeded_at"))?.value !== seedAtStart) return false;
        if ((await db.meta.get("active_user_id"))?.value !== resolveUserId(session)) return false;
        for (const [tableName, incomingList] of grouped.entries()) {
          const tbl = db.table(tableName);
          if (tableName === "attendance" || tableName === "immunisation") {
            await (tableName === "attendance"
              ? mergeCompoundRecords(tbl, incomingList, "attendance_id", "date")
              : mergeCompoundRecords(tbl, incomingList, "imm_id", "vaccine"));
            continue;
          }
          const uuids = incomingList.map((r) => r.client_uuid).filter(Boolean);
          const existingRows = uuids.length > 0 ? await tbl.where("client_uuid").anyOf(uuids).toArray() : [];
          const existingByUuid = new Map(existingRows.map((r) => [r.client_uuid, r]));
          const winners = incomingList.map((incoming) =>
            resolveLastWriteWins(existingByUuid.get(incoming.client_uuid), incoming),
          );
          await tbl.bulkPut(winners);
        }
        if (serverTs) await db.meta.put({ key: "last_sync_at", value: serverTs });
        return true;
      });
      if (!applied) return { ok: false, accepted };
      return {
        ok: true,
        accepted,
        lastSyncAt: serverTs,
        message: accepted > 0
          ? msg(`${accepted} रिकॉर्ड सिंक हो गए।`, `${accepted} records synced.`)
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
      accepted: 0,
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
        prev_weight_kg: prevWeightKg,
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
