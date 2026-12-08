import guidelineKb from "../../../content/guideline_kb.json" with { type: "json" };
import { apiUrl, getAuthToken } from "./syncClient.js";
import { getThreshold, THRESHOLDS } from "./thresholds.js";
import { answerLocalWard } from "./poochhiyeOffline.js";
import { detectIntent, guidelineTopics, normalizeQuestion, requestedAgeMonths } from "./poochhiyeIntent.js";

export const POOCHHIYE_REFUSAL_HI = "इस सवाल के लिए वार्ड रिकॉर्ड या गाइडबुक में भरोसेमंद जानकारी नहीं मिली।";
export const POOCHHIYE_REFUSAL_EN = "I couldn't find matching ward records or guidebook guidance for this question.";

function refusal(wardId = null) {
  return { grounded: false, refused: true, mode: "REFUSED", ward_id: wardId, trace: [], ward_facts: {},
    answer_hi: POOCHHIYE_REFUSAL_HI, answer_en: POOCHHIYE_REFUSAL_EN, citations: [] };
}

function ageRange(band) {
  const match = /^(\d+)_(\d+)M$/i.exec(band || "");
  return match ? [Number(match[1]), Number(match[2]) + (match[2] === "59" ? 1 : 0)] : null;
}

export function searchOfflineKb(question = "", snippets = guidelineKb, opts = {}) {
  const gate = Number(opts.similarityGate ?? getThreshold("poochhiye", "similarity_gate", THRESHOLDS.poochhiye.similarity_gate));
  const limit = Number(opts.maxSnippets ?? getThreshold("poochhiye", "max_snippets", THRESHOLDS.poochhiye.max_snippets));
  const intent = opts.intent || detectIntent(question);
  const topics = new Set(intent.clinical);
  const age = requestedAgeMonths(question);
  let ageTarget = age == null ? ageRange(opts.ageBand) : [age, age + 1];
  const words = new Set(normalizeQuestion(question).split(" "));
  if (topics.has("feeding") && !ageTarget) {
    if (["ebf", "breastfeeding", "breastfeed", "स्तनपान", "stanpan", "दूध", "doodh"].some((word) => words.has(word))) ageTarget = [0, 6];
    else topics.delete("feeding");
  }
  if (topics.has("post_discharge")) topics.delete("discharge");
  if (topics.has("post_discharge") || topics.has("discharge")) topics.delete("referrals");
  if (topics.has("conversion") || topics.has("quality")) topics.delete("measurement");
  const candidates = new Set([...topics].flatMap((topic) => guidelineTopics[topic] || []));
  if (topics.has("muac") && ageTarget?.[1] <= 6) candidates.add("KB_03_SAM_0_6M");
  if (intent.dangerSign && topics.has("sam")) candidates.add("KB_04_NRC_ADMISSION");
  const citations = (snippets || []).flatMap((row) => {
    const chunkId = row.chunk_id || row.snippet_id;
    if (!candidates.has(chunkId) || (intent.dangerSign && !row.referral_hi)) return [];
    const band = ageRange(row.age_band);
    if (band && ageTarget && (band[0] >= ageTarget[1] || ageTarget[0] >= band[1])) return [];
    const tokens = new Set(normalizeQuestion(`${row.title_hi || ""} ${row.content_hi || ""} ${row.content_en || ""}`).split(" "));
    const score = Number((0.5 + 0.5 * [...words].filter((word) => tokens.has(word)).length / Math.max(1, words.size)).toFixed(4));
    return score >= gate ? [{ ...row, chunk_id: chunkId, score }] : [];
  }).sort((a, b) => b.score - a.score || a.chunk_id.localeCompare(b.chunk_id)).slice(0, limit);
  if (!citations.length) return refusal();
  const top = citations[0];
  return { ...refusal(), grounded: true, refused: false, mode: "OFFLINE_KB", citations,
    trace: [{ tool: "guideline_kb", matches: citations.length }],
    answer_hi: intent.dangerSign ? top.referral_hi : top.summary_hi || top.content_hi,
    answer_en: intent.dangerSign ? top.referral_en : top.summary_en || top.content_en || top.content_hi };
}

export async function askPoochhiye({ question, session = null, wardId = null, asof = null, childId = null,
  readOnly = false, localContext = null, snippets = guidelineKb, signal } = {}) {
  const q = String(question || "").trim();
  const scopeWard = session?.scope === "AWW" ? session.wardId : wardId;
  if ((!q && !childId) || (session?.scope === "AWW" && (!scopeWard || (wardId && wardId !== scopeWard)))) return refusal();

  if (session && !readOnly && typeof navigator !== "undefined" && navigator.onLine) {
    try {
      const token = await getAuthToken(session);
      const response = await fetch(apiUrl("/api/v1/qa/poochhiye"), {
        method: "POST", signal,
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ question: q, ward_id: scopeWard, asof, child_id: childId }),
      });
      if (response.ok) return { ...refusal(scopeWard), ...await response.json() };
      if (response.status === 401 || response.status === 403) return refusal(scopeWard);
    } catch (error) {
      if (signal?.aborted) throw error;
      // When the server is unavailable, use the dated local snapshot.
    }
  }

  const intent = detectIntent(q);
  const scoped = ["AWW", "MUKHYA_SEVIKA", "ADMIN"].includes(session?.scope);
  const local = scoped ? answerLocalWard({ question: q, intent, childId, wardId: scopeWard, asof, localContext }) : null;
  if (local && local.mode !== "WARD_FACTS") return local;
  const kb = searchOfflineKb(q, snippets, { intent });
  if (!local) return { ...kb, ward_id: scopeWard };
  if (kb.refused && !intent.dangerSign) return local;
  const clinical = kb.refused
    ? { answer_hi: "इस सवाल के लिए गाइडबुक में रेफरल का निर्देश नहीं मिला।", answer_en: "The guidebook has no matching referral step for this question." }
    : kb;
  const combine = (ward, guide) => {
    const length = guide.trim().split(/(?<=[।.!?])\s+/u).length;
    return `${ward.trim().split(/(?<=[।.!?])\s+/u).slice(0, Math.max(1, 4 - length)).join(" ")} ${guide}`;
  };
  return { ...local, mode: kb.refused ? local.mode : "WARD_KB", citations: kb.citations,
    trace: [...local.trace, ...kb.trace], answer_hi: combine(local.answer_hi, clinical.answer_hi), answer_en: combine(local.answer_en, clinical.answer_en) };
}
