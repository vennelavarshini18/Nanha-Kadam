import guidelineKb from "../../../content/guideline_kb.json" with { type: "json" };
import coaching from "../../../content/impact_coaching.json" with { type: "json" };
import { indiaDate } from "./calendarDate.js";
import { THRESHOLDS } from "./thresholds.js";

const TIER_SEVERITY = { GREEN: 0, YELLOW: 1, RED: 2 };
const URGENT_FOCUS = { DANGER_SIGN: 0, SAM: 1, REFERRAL_OPEN: 2, NRC_REFERRAL: 3 };
const impactKb = new Map(guidelineKb.map((row) => [row.chunk_id, row]));
export const IMPACT_PRAISE_FALLBACK = coaching.praise;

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

export function firstImpactSentence(text) {
  const end = /[।!?]+|\.(?!\d)/u.exec(text);
  return (end ? text.slice(0, end.index + end[0].length) : text).trim();
}

export function describeImpactFocus(feedback) {
  const code = feedback.top_triggers?.[0];
  const count = feedback.focus_signals?.[code];
  if (!Number.isInteger(count) || count <= 0) return null;
  const rule = coaching.focus[code];
  const pair = count === 1 ? rule?.singular_signal || rule?.signal : rule?.signal;
  return pair?.map((text) => text.replace("{count}", String(count))) || null;
}

function retrieveImpactSnippets(rule, snippets) {
  const tokenize = (text) => new Set(text.toLowerCase().split(/[^\p{L}\p{M}\p{N}_]+/u).filter((word) => word.length >= 2));
  const queryWords = [...tokenize(rule.query)];
  const ids = new Set(snippets.map((row) => row?.chunk_id || row?.snippet_id));
  return [...ids].flatMap((id) => {
    const row = impactKb.get(id);
    if (!row || !rule.topics.includes(row.topic)) return [];
    const words = tokenize(`${row.chunk_id} ${row.topic} ${row.title_hi} ${row.content_hi}`);
    return [{ ...row, score: queryWords.filter((word) => words.has(word)).length }];
  }).sort((a, b) => b.score - a.score || rule.topics.indexOf(a.topic) - rule.topics.indexOf(b.topic) ||
    a.chunk_id.localeCompare(b.chunk_id)).slice(0, 2);
}

export function computeLocalImpactFeedback({
  stats, evaluatedChildren = [], detailsMap = {}, snippets = guidelineKb, asof = indiaDate(), worker = null,
  wardId = stats?.ward_id,
} = {}) {
  const day = isoDate(asof) || indiaDate();
  const inMonth = day.slice(0, 7);
  const recent = new Date(Date.parse(`${day}T00:00:00Z`) - 13 * 86_400_000).toISOString().slice(0, 10);
  const signalCounts = new Map();
  let openReferrals = 0;
  const focus = coaching.focus;
  const available = (row, field) => !row.deleted_at && (!isoDate(row[field]) || isoDate(row[field]) <= day);
  const children = evaluatedChildren.filter(({ child }) => child && !child.is_practice &&
    (!wardId || child.ward_id === wardId) && available(child, "dob") && available(child, "enrolled_at"));
  const records = stats || computeLocalWorkerImpact({ evaluatedChildren: children, detailsMap, asof: day });

  for (const { child, risk } of children) {
    const detail = detailsMap[child.child_id] || {};
    const triggers = new Set();
    const record = (trigger) => {
      if (typeof trigger !== "string") return;
      let code = trigger.toUpperCase();
      if (code.startsWith("SAM_")) code = "SAM";
      if (code.startsWith("MAM_")) code = "MAM";
      if (Object.hasOwn(focus, code)) triggers.add(code);
    };

    if (risk && available(risk, "asof")) {
      for (const code of [risk.trigger, risk.l1Class || risk.l1_class, ...(risk.l2Flags || risk.l2_flags || [])]) record(code);
    }
    for (const action of detail.actions || []) {
      if (available(action, "created") && !action.override_not_applicable &&
          (action.status === "OPEN" || isoDate(action.resolved_at) > day)) record(action.trigger);
    }
    for (const ration of detail.thr || []) {
      if (ration.deleted_at || ration.entitled === false || ration.period !== inMonth ||
          (ration.collected && !(isoDate(ration.collected_on) > day))) continue;
      if (ration.miss_reason === "STOCKOUT") record("STOCKOUT");
      if (ration.miss_reason === "FAMILY_ABSENT") record("SILENT_DROPOFF");
    }
    for (const row of detail.referrals || []) {
      if (available(row, "created") && (["GENERATED", "SENT", "ADMITTED"].includes(row.status) ||
        isoDate(row.discharged_on) > day)) openReferrals += 1;
    }
    if ((detail.illness || []).some((row) => row.type === "DIARRHOEA" &&
      available(row, "start") && isoDate(row.start) >= recent)) record("DIARRHOEA");
    if ((detail.measurements || []).some((row) => !row.is_practice && available(row, "date") && row.dq_flagged)) record("DQ_REVIEW");
    for (const code of triggers) signalCounts.set(code, (signalCounts.get(code) || 0) + 1);
  }
  signalCounts.set("REFERRAL_OPEN", openReferrals);
  if (worker?.status === "IN_TRAINING" || (!worker?.status && worker?.abhyas_completed === false)) signalCounts.set("ABHYAS", 1);

  const topTriggers = Object.keys(focus).filter((code) => signalCounts.get(code) > 0).sort((a, b) =>
    (URGENT_FOCUS[a] ?? 4) - (URGENT_FOCUS[b] ?? 4) || signalCounts.get(b) - signalCounts.get(a),
  ).slice(0, 3);
  const rule = focus[topTriggers[0] || "ROUTINE"];
  const citations = retrieveImpactSnippets(rule, snippets);
  const achievements = coaching.feedback_priority.filter((metric) => Number.isFinite(records[metric]) && records[metric] > 0 &&
    (metric !== "actions_closed" || !(records.on_time_followups > 0))).slice(0, 2).map((metric) => {
    const count = records[metric];
    const pair = count === 1 ? coaching.singular_achievements[metric] : coaching.achievements[metric];
    return pair.map((text) => text.replace("{count}", String(count)));
  });
  const [feedbackHi, feedbackEn] = achievements.length
    ? [0, 1].map((index) => achievements.map((pair) => pair[index]).join(" "))
    : coaching.empty;
  const excerpts = rule.read_summary && citations.length
    ? ["summary_hi", "summary_en"].map((field) => firstImpactSentence(citations[0][field] || ""))
    : [];
  const nextFocus = excerpts.length && excerpts.every((sentence) => sentence && !/\p{N}/u.test(sentence))
    ? rule.text.map((text, index) => `${text} ${excerpts[index]}`)
    : rule.text;
  return {
    top_triggers: topTriggers, focus_signals: Object.fromEntries(topTriggers.map((code) => [code, signalCounts.get(code)])),
    feedback_hi: feedbackHi, feedback_en: feedbackEn,
    next_focus_hi: nextFocus[0], next_focus_en: nextFocus[1], citations, feedback_mode: "DETERMINISTIC_RAG",
  };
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
    if (!child || child.is_practice || child.deleted_at) continue;
    const detail = detailsMap[child.child_id] || {};
    const cleanMeas = (detail.measurements || [])
      .filter((m) => !m.deleted_at && !m.is_practice && !m.dq_flagged && (isoDate(m.date || m.measured_at) || "") <= asofStr)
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
