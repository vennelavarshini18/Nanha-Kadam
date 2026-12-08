import assert from "node:assert/strict";
import test from "node:test";
import { importOfflineAccess, verifyOfflineAccess } from "../src/lib/offlineAccess.js";

test("signed offline access expires for regular accounts and stays open for demo accounts", async () => {
  const keys = await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"],
  );
  const publicKey = await crypto.subtle.exportKey("jwk", keys.publicKey);
  const base64 = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const header = base64({ alg: "ES256" });
  const expiry = 1_800_000_000;
  const claims = {
    aud: "nanha-kadam-offline",
    user_id: "usr_aww_3",
    role: "AWW",
    ward_id: "ward_3",
    demo_mode: false,
    exp: expiry,
  };
  const payload = base64(claims);
  const signature = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" }, keys.privateKey, new TextEncoder().encode(`${header}.${payload}`),
  );
  const encodedSignature = Buffer.from(signature).toString("base64url");
  const access = await importOfflineAccess({ grant: `${header}.${payload}.${encodedSignature}`, public_key: publicKey });
  assert.equal(access.key.extractable, false);
  assert.deepEqual(await verifyOfflineAccess(access, expiry * 1000 - 1), claims);
  assert.equal(await verifyOfflineAccess(access, expiry * 1000), null);
  assert.equal(await verifyOfflineAccess(null, expiry * 1000 - 1), null);

  const changed = base64({ ...claims, role: "MUKHYA_SEVIKA", ward_id: null });
  assert.equal(await verifyOfflineAccess({
    ...access, grant: `${header}.${changed}.${encodedSignature}`,
  }, expiry * 1000 - 1), null);

  const demoClaims = { ...claims, demo_mode: true };
  const demoPayload = base64(demoClaims);
  assert.equal(await verifyOfflineAccess({
    ...access, grant: `${header}.${demoPayload}.${encodedSignature}`,
  }, expiry * 1000), null);
  const demoSignature = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" }, keys.privateKey, new TextEncoder().encode(`${header}.${demoPayload}`),
  );
  const demoAccess = await importOfflineAccess({
    grant: `${header}.${demoPayload}.${Buffer.from(demoSignature).toString("base64url")}`,
    public_key: publicKey,
  });
  assert.deepEqual(await verifyOfflineAccess(demoAccess, expiry * 1000 + 1), demoClaims);
});
