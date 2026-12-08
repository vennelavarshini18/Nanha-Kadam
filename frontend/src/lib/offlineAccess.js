function decodeBase64Url(value) {
  return Uint8Array.from(atob(value.replace(/-/g, "+").replace(/_/g, "/")), (byte) => byte.charCodeAt(0));
}

/** The verification key is provisioned only by a successful online sign-in or session check. */
export async function importOfflineAccess(access) {
  if (!access?.grant || !globalThis.crypto?.subtle) return null;
  try {
    const key = await crypto.subtle.importKey(
      "jwk", access.public_key, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"],
    );
    return { key, grant: access.grant };
  } catch {
    return null;
  }
}

export async function verifyOfflineAccess(access, now = Date.now()) {
  if (!access?.key || !globalThis.crypto?.subtle) return null;
  try {
    const parts = access.grant.split(".");
    if (parts.length !== 3) return null;
    const [header, payload, signature] = parts;
    const decoder = new TextDecoder();
    if (JSON.parse(decoder.decode(decodeBase64Url(header))).alg !== "ES256") return null;
    const valid = await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" }, access.key, decodeBase64Url(signature),
      new TextEncoder().encode(`${header}.${payload}`),
    );
    if (!valid) return null;
    const claims = JSON.parse(decoder.decode(decodeBase64Url(payload)));
    if (claims.aud !== "nanha-kadam-offline" || !Number.isSafeInteger(claims.exp)) return null;
    if (claims.demo_mode !== true && claims.exp * 1000 <= now) return null;
    return claims;
  } catch {
    return null;
  }
}
