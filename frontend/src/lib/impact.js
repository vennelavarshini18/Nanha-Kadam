import { THRESHOLDS } from "./thresholds.js";

const TIER_SEVERITY = { GREEN: 0, YELLOW: 1, RED: 2 };

export const IMPACT_BADGES = {
  TIMELY_FOLLOWUP: ["समय पर फॉलो-अप", "Timely Follow-up"],
  RECOVERY: ["पोषण सुधार मित्र", "Nutrition Recovery"],
  MEASUREMENT_QUALITY: ["माप की गुणवत्ता", "Measurement Quality"],
  HOME_VISIT_COVERAGE: ["पूरी गृह भेंट कवरेज", "Home Visit Coverage"],
};

function isoDate(val) {
  if (!val) return null;
  const s = String(val).trim().slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
}

function daysBetweenIso(startIso, endIso) {
  const t1 = Date.parse(`${startIso}T00:00:00Z`);
  const t2 = Date.parse(`${endIso}T00:00:00Z`);
  if (!Number.isFinite(t1) || !Number.isFinite(t2)) return 0;
  return Math.round((t2 - t1) / 86400000);
}

/**
 * Pure F6 Mera Prabhaav metrics calculation for ops (non-practice) children.
 * Mirrors Part 2 §F6 rules (min >= 2 clean measurements spaced >= 21d apart for improved).
 */
export function computeLocalWorkerImpact({
  evaluatedChildren = [],
  detailsMap = {},
  asof = "2026-10-15",
} = {}) {
  const minClean = THRESHOLDS.impact.min_clean_measurements;
  const minDays = THRESHOLDS.impact.min_days_between;
  const asofStr = isoDate(asof) || "2026-10-15";

  let childrenFollowed = 0;
  let flaggedEarly = 0;
  let improved = 0;
  let closedActions = 0;
  let openedActions = 0;
  let referralsCompleted = 0;
  let visitsVerified = 0;
  let counsellingPlaysCount = 0;

  for (const { child, risk } of evaluatedChildren) {
    if (!child || child.is_practice) continue;
    const detail = detailsMap[child.child_id] || {};
    const cleanMeas = (detail.measurements || [])
      .filter((m) => !m.deleted_at && !m.dq_flagged && (isoDate(m.date || m.measured_at) || "") <= asofStr)
      .sort((a, b) =>
        String(a.date || a.measured_at || "").localeCompare(String(b.date || b.measured_at || "")),
      );
    const visits = (detail.visits || []).filter((v) => !v.deleted_at);

    if (cleanMeas.length >= 1 || visits.length >= 1) {
      childrenFollowed += 1;
    }

    if (risk && risk.l1Class === "NORMAL" && risk.tier !== "GREEN") {
      flaggedEarly += 1;
    }

    if (cleanMeas.length >= minClean) {
      const first = cleanMeas[0];
      const last = cleanMeas[cleanMeas.length - 1];
      const d1 = isoDate(first.date || first.measured_at);
      const d2 = isoDate(last.date || last.measured_at);
      if (d1 && d2 && daysBetweenIso(d1, d2) >= minDays) {
        const startRank = TIER_SEVERITY[first.tier] ?? 0;
        const endRank = TIER_SEVERITY[last.tier] ?? TIER_SEVERITY[risk?.tier] ?? 0;
        if (endRank < startRank) {
          improved += 1;
        }
      }
    }

    for (const act of detail.actions || []) {
      if (act.deleted_at) continue;
      openedActions += 1;
      if (act.status === "DONE" || act.status === "RE_MEASURED" || act.status === "CLOSED") {
        closedActions += 1;
      }
    }

    for (const ref of detail.referrals || []) {
      if (!ref.deleted_at && ["ADMITTED", "DISCHARGED", "COMPLETED"].includes(ref.status)) {
        referralsCompleted += 1;
      }
    }

    for (const v of visits) {
      if (v.gps_status === "VERIFIED") visitsVerified += 1;
    }

    for (const p of detail.counsellingPlays || []) {
      if (!p.deleted_at && p.completed) counsellingPlaysCount += 1;
    }
  }

  return {
    month: asofStr.slice(0, 7),
    children_followed: childrenFollowed,
    flagged_early: flaggedEarly,
    improved,
    actions_closed: closedActions,
    actions_opened: openedActions,
    referrals_completed: referralsCompleted,
    visits_confirmed: visitsVerified,
    counselling_plays: counsellingPlaysCount,
  };
}

/**
 * Render an offline Client Canvas-to-PNG card for verified Mera Prabhaav sharing.
 */
export async function renderImpactPngBlob({
  workerName = "आंगनवाड़ी कार्यकर्ता",
  wardLabel = "वार्ड 3",
  metrics = {},
  verifiedAt = null,
  praiseNote = "",
  lang = "hi",
} = {}) {
  if (typeof document === "undefined") return null;
  const canvas = document.createElement("canvas");
  canvas.width = 720;
  canvas.height = 460;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  ctx.fillStyle = "#F4F6F3";
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  ctx.fillStyle = "#2F483B";
  ctx.fillRect(0, 0, canvas.width, 92);

  ctx.fillStyle = "#FFFFFF";
  ctx.font = "bold 28px sans-serif";
  ctx.fillText(
    lang === "en" ? "Nanha Kadam · My Impact" : "नन्हा कदम · मेरा प्रभाव",
    32,
    46,
  );
  ctx.font = "18px sans-serif";
  ctx.fillStyle = "#D4E4DA";
  ctx.fillText(`${workerName} · ${wardLabel} · ${metrics.month || "2026-10"}`, 32, 74);

  const tiles = [
    {
      label: lang === "en" ? "Children Followed" : "बच्चों की निगरानी",
      val: String(metrics.children_followed ?? 0),
    },
    {
      label: lang === "en" ? "Flagged Early" : "समय से पहले पहचान",
      val: String(metrics.flagged_early ?? 0),
    },
    {
      label: lang === "en" ? "Improved (21d+ clean)" : "स्थिति में सुधार (21+ दिन)",
      val: String(metrics.improved ?? 0),
    },
    {
      label: lang === "en" ? "Follow-ups Done" : "पूर्ण फॉलो-अप",
      val: String(metrics.actions_closed ?? 0),
    },
  ];

  tiles.forEach((tile, idx) => {
    const col = idx % 2;
    const row = Math.floor(idx / 2);
    const x = 32 + col * 336;
    const y = 118 + row * 112;
    ctx.fillStyle = "#FFFFFF";
    ctx.fillRect(x, y, 316, 94);
    ctx.strokeStyle = "#C5D3CA";
    ctx.strokeRect(x, y, 316, 94);

    ctx.fillStyle = "#4A5A53";
    ctx.font = "16px sans-serif";
    ctx.fillText(tile.label, x + 16, y + 32);

    ctx.fillStyle = "#1E2925";
    ctx.font = "bold 32px sans-serif";
    ctx.fillText(tile.val, x + 16, y + 74);
  });

  if (praiseNote) {
    ctx.fillStyle = "#E6ECE8";
    ctx.fillRect(32, 344, 656, 48);
    ctx.fillStyle = "#2F483B";
    ctx.font = "16px sans-serif";
    ctx.fillText(`★ ${praiseNote}`.slice(0, 74), 46, 374);
  }

  ctx.fillStyle = "#4A5A53";
  ctx.font = "14px sans-serif";
  ctx.fillText(
    verifiedAt
      ? lang === "en"
        ? `Verified: ${String(verifiedAt).slice(0, 10)} · Indicators are for support only, not evaluation.`
        : `सत्यापित: ${String(verifiedAt).slice(0, 10)} · संकेतक सिर्फ़ सहायता के लिए हैं, मूल्यांकन के लिए नहीं।`
      : lang === "en"
        ? "Pending verification · Indicators are for support only, not evaluation."
        : "प्रतीक्षित · संकेतक सिर्फ़ सहायता के लिए हैं, मूल्यांकन के लिए नहीं।",
    32,
    430,
  );

  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob), "image/png");
  });
}
