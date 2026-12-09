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
  if (intent.dangerSign) {
    if (topics.has("sam")) candidates.add("KB_04_NRC_ADMISSION");
    for (const id of candidates) {
      if (id !== "KB_04_NRC_ADMISSION" && id !== "KB_11_WHO_OEDEMA_CHECK") candidates.delete(id);
    }
  }
  const citations = (Array.isArray(snippets) ? snippets : []).flatMap((row) => {
    if (!row || typeof row !== "object") return [];
    const chunkId = row.chunk_id || row.snippet_id;
    if (!candidates.has(chunkId) || (intent.dangerSign && !(row.referral_hi && row.referral_en))) return [];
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

function normalizeOnlineAnswer(value, wardId) {
  if (!value || typeof value.mode !== "string" || typeof value.refused !== "boolean" || typeof value.grounded !== "boolean") {
    throw new Error("Invalid Poochhiye answer");
  }
  const hi = typeof value.answer_hi === "string" && value.answer_hi.trim();
  const en = typeof value.answer_en === "string" && value.answer_en.trim();
  if (!hi && !en) throw new Error("Empty Poochhiye answer");
  const facts = value.ward_facts && typeof value.ward_facts === "object" && !Array.isArray(value.ward_facts) ? value.ward_facts : {};
  return {
    ...refusal(wardId), ...value, answer_hi: hi || en, answer_en: en || hi, ward_facts: facts,
    citations: Array.isArray(value.citations) ? value.citations.filter((row) => row && typeof row.chunk_id === "string"
      && typeof row.title_hi === "string" && typeof row.source === "string") : [],
    trace: Array.isArray(value.trace) ? value.trace.filter((row) => row && typeof row.tool === "string") : [],
  };
}

async function requestOnlineAnswer(body, token, wardId, signal, timeoutMs) {
  if (signal?.aborted) throw new DOMException("Poochhiye request cancelled", "AbortError");
  const controller = new AbortController();
  const abort = () => controller.abort(signal.reason);
  signal?.addEventListener("abort", abort, { once: true });
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(apiUrl("/api/v1/qa/poochhiye"), {
      method: "POST", signal: controller.signal,
      headers: { "Accept": "application/json", "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body,
    });
    if (!response.ok) return { status: response.status };
    if (!response.headers.get("content-type")?.toLowerCase().includes("application/json")) {
      throw new Error("Expected JSON from Poochhiye");
    }
    return { status: response.status, answer: normalizeOnlineAnswer(await response.json(), wardId) };
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener("abort", abort);
  }
}

export async function askPoochhiye({ question, session = null, wardId = null, asof = null, childId = null,
  readOnly = false, localContext = null, snippets = guidelineKb, signal, timeoutMs = 12_000, onSlow } = {}) {
  const q = String(question || "").trim();
  const worker = session?.scope === "AWW";
  const scopeWard = worker ? session.wardId || null : wardId;
  if ((!q && !childId) || (worker && wardId && wardId !== scopeWard)) return refusal();

  let denied = false;
  let partialAnswer = null;
  if (session && !readOnly && typeof navigator !== "undefined" && navigator.onLine) {
    const slow = onSlow && setTimeout(onSlow, 1_500);
    try {
      const token = await getAuthToken(session);
      const body = JSON.stringify({ question: q, ward_id: scopeWard, asof, child_id: childId });
      for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
          const { status, answer } = await requestOnlineAnswer(body, token, scopeWard, signal, timeoutMs);
          if (answer) {
            if (!answer.degraded) return answer;
            partialAnswer = answer;
            break;
          }
          if (status === 401 || status === 403) denied = true;
          if (status < 500 && status !== 408 && status !== 429) break;
        } catch {
          if (signal?.aborted || !navigator.onLine) break;
        }
      }
    } catch {
      // A missing cached token can still leave an authenticated offline session.
    } finally {
      clearTimeout(slow);
    }
  }

  if (signal?.aborted) throw new DOMException("Poochhiye request cancelled", "AbortError");
  const intent = detectIntent(q);
  const scoped = worker ? Boolean(scopeWard) : ["MUKHYA_SEVIKA", "ADMIN"].includes(session?.scope);
  const local = scoped && !denied ? answerLocalWard({ question: q, intent, childId, wardId: scopeWard, asof, localContext }) : null;
  const cached = (answer) => answer.refused && partialAnswer ? partialAnswer : { ...answer, local: true };
  if (local && local.mode !== "WARD_FACTS") return cached(local);
  const kb = searchOfflineKb(q, snippets, { intent });
  if (!local) return cached({ ...kb, ward_id: scopeWard });
  if (kb.refused && !intent.dangerSign) return cached(local);
  const clinical = kb.refused
    ? { answer_hi: "इस सवाल के लिए गाइडबुक में रेफरल का निर्देश नहीं मिला।", answer_en: "The guidebook has no matching referral step for this question." }
    : kb;
  const combine = (ward, guide) => {
    const length = guide.trim().split(/(?<=[।.!?])\s+/u).length;
    return `${ward.trim().split(/(?<=[।.!?])\s+/u).slice(0, Math.max(1, 4 - length)).join(" ")} ${guide}`;
  };
  return cached({ ...local, mode: kb.refused ? local.mode : "WARD_KB", citations: kb.citations,
    trace: [...local.trace, ...kb.trace], answer_hi: combine(local.answer_hi, clinical.answer_hi), answer_en: combine(local.answer_en, clinical.answer_en) });
}
