import featureFlags from "../../../config/features.json" with { type: "json" };

export const PART3_FEATURE_DEFAULTS = Object.freeze({
  kalman_growth: false,
  cluster_agent: false,
  poochhiye: false,
});

let runtimeOverrides = {};

export function isFeatureEnabled(flag, fallback = false) {
  if (Object.prototype.hasOwnProperty.call(runtimeOverrides, flag)) {
    return Boolean(runtimeOverrides[flag]);
  }
  if (featureFlags && typeof featureFlags === "object" && Object.prototype.hasOwnProperty.call(featureFlags, flag)) {
    return Boolean(featureFlags[flag]);
  }
  if (Object.prototype.hasOwnProperty.call(PART3_FEATURE_DEFAULTS, flag)) {
    return Boolean(PART3_FEATURE_DEFAULTS[flag]);
  }
  return fallback;
}

export function getAllFeatureFlags() {
  return {
    ...PART3_FEATURE_DEFAULTS,
    ...(featureFlags || {}),
    ...runtimeOverrides,
  };
}

export function setFeatureFlags(overrides = {}) {
  const known = getAllFeatureFlags();
  const next = { ...runtimeOverrides };
  for (const [k, v] of Object.entries(overrides)) {
    if (Object.prototype.hasOwnProperty.call(known, k)) {
      next[k] = Boolean(v);
    }
  }
  runtimeOverrides = next;
  return getAllFeatureFlags();
}

export function resetFeatureFlags() {
  runtimeOverrides = {};
  return getAllFeatureFlags();
}
