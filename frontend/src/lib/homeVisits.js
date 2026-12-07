import { TIER_ORDER } from "./riskEngine.js";

export const VALID_TIERS = ["RED", "YELLOW", "GREEN"];

/**
 * Normalize tier string (e.g. "green", "Green", "GREEN") to canonical uppercase enum.
 */
export function normalizeTier(tier) {
  const upper = String(tier || "GREEN").trim().toUpperCase();
  return VALID_TIERS.includes(upper) ? upper : "GREEN";
}

/**
 * Compute per-tier counts for Home Visit (0-3 yrs) items.
 */
export function getHomeVisitCounts(items = []) {
  const counts = { ALL: 0, RED: 0, YELLOW: 0, GREEN: 0 };
  for (const item of items || []) {
    if (!item?.risk) continue;
    const t = normalizeTier(item.risk.tier);
    counts.ALL += 1;
    counts[t] += 1;
  }
  return counts;
}

/**
 * Filter and sort Home Visit items by tier (RED -> YELLOW -> GREEN) and optional search query.
 */
export function filterAndSortHomeVisits(
  items = [],
  { tierFilter = "ALL", searchQuery = "" } = {},
) {
  const normalizedFilter =
    String(tierFilter || "ALL").trim().toUpperCase() === "ALL"
      ? "ALL"
      : normalizeTier(tierFilter);
  const q = String(searchQuery || "").trim().toLowerCase();

  return [...(items || [])]
    .filter((item) => {
      if (!item?.risk) return false;
      if (item.risk.ageMode && item.risk.ageMode !== "HOME_VISIT") return false;
      const t = normalizeTier(item.risk.tier);
      if (normalizedFilter !== "ALL" && t !== normalizedFilter) return false;
      if (!q) return true;
      const nameHi = String(item.child?.name_hi || "").toLowerCase();
      const nameEn = String(item.child?.name || "").toLowerCase();
      return nameHi.includes(q) || nameEn.includes(q);
    })
    .sort(
      (a, b) =>
        (TIER_ORDER[normalizeTier(a.risk.tier)] ?? 9) -
        (TIER_ORDER[normalizeTier(b.risk.tier)] ?? 9),
    );
}
