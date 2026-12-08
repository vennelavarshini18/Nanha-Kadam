import "fake-indexeddb/auto";
import assert from "node:assert/strict";
import { test } from "node:test";
import Dexie from "dexie";
import { decryptText, encryptText, generateFieldKey } from "../src/db/fieldCrypto.js";
import {
  db, lockOfflineDatabase, migrateMaternalLocalStorage, selectRememberedOfflineDatabase, unlockOfflineDatabase,
} from "../src/db/dexie.js";
import { restoreOfflineSession, saveSessionForCachedAccount, syncNow } from "../src/lib/syncClient.js";

test("offline AES-GCM protects Hindi and English with fresh IVs and authenticated context", async () => {
  const key = await generateFieldKey();
  const wrongKey = await generateFieldKey();
  assert.equal(key.extractable, false);
  const context = "children.name";
  for (const text of ["Aarav", "आरव", "", null]) {
    const first = await encryptText(key, context, text);
    assert.equal(await decryptText(key, context, first), text);
    if (text === null) continue;
    assert.notEqual(first, await encryptText(key, context, text));
    await assert.rejects(decryptText(wrongKey, context, first));
    await assert.rejects(decryptText(key, "children.name_hi", first));
    const data = atob(first.slice(7));
    const tampered = btoa(data.slice(0, -1) + String.fromCharCode(data.charCodeAt(data.length - 1) ^ 1));
    await assert.rejects(decryptText(key, context, `enc:v1:${tampered}`));
  }
});

test("a signed cached offline grant reopens the account and the outbox sends decrypted JSON", async (t) => {
  const session = { userId: "usr_sync", scope: "AWW", wardId: "ward_3", demoMode: false };
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
  const segment = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const encoded = `${segment({ alg: "ES256" })}.${segment({
    aud: "nanha-kadam-offline", exp: Math.floor(Date.now() / 1000) + 1800,
    user_id: session.userId, role: session.scope, ward_id: session.wardId, demo_mode: false,
  })}`;
  const signature = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" }, pair.privateKey, new TextEncoder().encode(encoded),
  );
  const grant = { key: pair.publicKey, grant: `${encoded}.${Buffer.from(signature).toString("base64url")}` };
  await unlockOfflineDatabase(session, { login: true });
  await db.meta.put({ key: "cache_owner", value: session });
  assert.equal(await saveSessionForCachedAccount(session, "private-sync-token", grant), true);
  await db.sync_queue.put({
    queue_id: "q_sync", record_id: "chd_sync", table: "children", status: "PENDING",
    ward_id: session.wardId, version: 1, client_uuid: crypto.randomUUID(),
    updated_at: "2026-12-01T00:00:00Z",
    payload: { child_id: "chd_sync", ward_id: session.wardId, name: "आरव" },
  });
  await lockOfflineDatabase({ forget: false });
  // Simulate reopening a persisted signed session after the tab's key was cleared.
  assert.equal((await restoreOfflineSession()).userId, session.userId);
  const globals = ["navigator", "document"].map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]);
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { onLine: true } });
  Object.defineProperty(globalThis, "document", { configurable: true, value: { documentElement: { lang: "en" } } });
  t.after(() => {
    for (const [name, descriptor] of globals) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
  });
  const fetch = t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(options.headers.Authorization, "Bearer private-sync-token");
    if (url.endsWith("/push")) {
      const body = JSON.parse(options.body);
      assert.equal(body.records[0].payload.name, "आरव");
      return Response.json({ accepted: 1, conflicts: [], rejected_indexes: [] });
    }
    return Response.json({ records: [] });
  });
  assert.equal((await syncNow(session)).ok, true);
  assert.equal(fetch.mock.calls.length, 2);
  assert.equal((await db.sync_queue.get("q_sync")).status, "SYNCED");
  await lockOfflineDatabase();
});

test("Dexie encrypts storage and nested outbox contents and isolates account databases", async () => {
  const workerA = { userId: "usr_a", scope: "AWW", wardId: "ward_1", demoMode: false };
  const workerB = { ...workerA, userId: "usr_b" };
  await unlockOfflineDatabase(workerA, { login: true });
  const child = { child_id: "chd_test", name: "आरव", mother_name: "Meera", caregiver_phone: "0123456789" };
  const token = "private-bearer-token";
  const queue = {
    queue_id: "queue_test", table: "child_onboarding", status: "PENDING",
    payload: { child, household: { head_name: "Meera" } },
    local_records: { children: [child] }, local_audit: { guardian_msg: "Private notes" },
  };
  await db.transaction("rw", db.children, db.sync_queue, db.meta, async () => {
    await db.children.put(child);
    await db.sync_queue.put(queue);
    await db.meta.put({ key: "auth_token", value: { userId: workerA.userId, token } });
    await db.meta.put({ key: "followups:private", value: [{ note: "Private notes" }] });
  });
  const raw = new Dexie(db.name);
  await raw.open();
  const rawRows = await Promise.all([
    raw.table("children").get(child.child_id), raw.table("sync_queue").get(queue.queue_id),
    raw.table("meta").get("auth_token"), raw.table("meta").get("followups:private"),
  ]);
  raw.close();
  assert.match(rawRows[0].name, /^enc:v1:/);
  assert.match(rawRows[1].payload.child.mother_name, /^enc:v1:/);
  assert.match(rawRows[1].payload.household.head_name, /^enc:v1:/);
  assert.match(rawRows[1].local_records.children[0].caregiver_phone, /^enc:v1:/);
  assert.match(rawRows[1].local_audit.guardian_msg, /^enc:v1:/);
  assert.match(rawRows[2].value.token, /^enc:v1:/);
  assert.match(rawRows[3].value, /^enc:v1:/);
  const next = await db.sync_queue.where("status").anyOf("PENDING", "CONFLICT").toArray();
  assert.deepEqual(next, [queue]);
  await db.sync_queue.filter((row) => row.payload.child.name === child.name).modify({ status: "CONFLICT" });
  assert.deepEqual(await db.sync_queue.get(queue.queue_id), { ...queue, status: "CONFLICT" });
  await lockOfflineDatabase();
  await unlockOfflineDatabase(workerB, { login: true });
  assert.equal(await db.children.count(), 0);
  assert.equal(await db.sync_queue.count(), 0);
  await lockOfflineDatabase();
  await unlockOfflineDatabase(workerA);
  assert.deepEqual(await db.children.get(child.child_id), child);

  const storage = new Map([
    ["nk_pregnant_women_v1", JSON.stringify({ owner: workerA, records: [{ id: "pw_1", ward_id: "ward_1", name: "Meera" }] })],
    ["nk_lactating_mothers_v1", JSON.stringify({ owner: workerB, records: [{ id: "lm_1", name: "माया" }] })],
  ]);
  await migrateMaternalLocalStorage({ getItem: (key) => storage.get(key), removeItem: (key) => storage.delete(key) });
  assert.equal(storage.has("nk_pregnant_women_v1"), false);
  assert.equal(storage.has("nk_lactating_mothers_v1"), true);
  assert.equal((await db.pregnant_women.get("pw_1")).name, "Meera");
  const rawMaternal = new Dexie(db.name);
  await rawMaternal.open();
  assert.match((await rawMaternal.table("pregnant_women").get("pw_1")).name, /^enc:v1:/);
  rawMaternal.close();
  await selectRememberedOfflineDatabase();
  await lockOfflineDatabase();
});

test("the verified legacy owner keeps pending rows after the IndexedDB backfill", async () => {
  const session = { userId: "usr_legacy", scope: "AWW", wardId: "ward_2", demoMode: false };
  const plaintext = { queue_id: "legacy_sync", table: "children", status: "PENDING",
    payload: { child_id: "legacy_child", name: "लीला" } };
  const oldDatabase = new Dexie("NanhaKadamDB");
  await oldDatabase.open();
  await oldDatabase.table("meta").put({ key: "cache_owner", value: session });
  await oldDatabase.table("sync_queue").put(plaintext);
  oldDatabase.close();

  await unlockOfflineDatabase(session, { login: true });
  assert.deepEqual(await db.sync_queue.get("legacy_sync"), plaintext);
  const raw = new Dexie(db.name);
  await raw.open();
  const ciphertext = (await raw.table("sync_queue").get("legacy_sync")).payload.name;
  assert.match(ciphertext, /^enc:v1:/);
  await lockOfflineDatabase();
  await unlockOfflineDatabase(session, { login: true });
  assert.equal((await raw.table("sync_queue").get("legacy_sync")).payload.name, ciphertext);
  raw.close();
  await lockOfflineDatabase();
});
