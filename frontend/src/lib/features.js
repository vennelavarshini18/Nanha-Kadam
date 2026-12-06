import featureFlags from "../../../config/features.json" with { type: "json" };

export function isFeatureEnabled(flag, fallback = false) {
  if (!featureFlags || typeof featureFlags !== "object") return fallback;
  if (Object.prototype.hasOwnProperty.call(featureFlags, flag)) {
    return Boolean(featureFlags[flag]);
  }
  return fallback;
}

export function getAllFeatureFlags() {
  return { ...(featureFlags || {}) };
}
