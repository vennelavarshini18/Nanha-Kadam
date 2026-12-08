import guidelineKb from "../../../content/guideline_kb.json" with { type: "json" };
import { apiUrl, getAuthToken } from "./syncClient.js";
import { getThreshold, THRESHOLDS } from "./thresholds.js";

export const POOCHHIYE_REFUSAL_HI =
  "गाइडबुक में जवाब नहीं मिला। सामान्य AI जवाब के लिए इंटरनेट से जुड़ें।";
export const POOCHHIYE_REFUSAL_EN =
  "No guidebook match was found. Connect to the internet for general AI answers.";

const EARLY_FEEDING_QUESTION =
  /^(?:what to feed at|व्हाट टू फीड एट|व्हाट टु फीड एट)\s+[0-5०-५]\s+(?:months?|मंथ्स|मंथ|महीने)[?।.]*$/iu;

const SYNONYM_GROUPS = [
  ["sam", "गंभीर", "कुपोषण", "severe", "wfh", "whz", "-3"],
  ["mam", "मध्यम", "moderate", "-2"],
  ["oedema", "सूजन", "पैर", "गड्ढा", "edema"],
  ["muac", "बांह", "बाँह", "टेप", "गोलाई", "11.5", "12.5"],
  ["nrc", "एनआरसी", "अस्पताल", "भर्ती", "छुट्टी", "appetite", "discharge"],
  ["breastfeed", "ebf", "स्तनपान", "माँ", "दूध", "पानी", "घुट्टी", "6", "छह"],
  ["complementary", "ऊपरी", "आहार", "खिचड़ी", "दाल", "दलिया", "गाढ़ा", "घी"],
  ["diarrhoea", "दस्त", "ors", "ओआरएस", "zinc", "जिंक", "पानी"],
  ["fever", "बुखार", "संक्रमण", "बीमारी", "illness"],
  ["vaccine", "टीका", "टीकाकरण", "uip", "vhnd", "कार्ड"],
  ["thr", "पोषाहार", "राशन", "hcm", "भोजन"],
  ["flatline", "वजन", "रुक", "वृद्धि", "बढ़"],
  ["letharg", "सुस्त", "सुस्ती", "खतरा", "खतरे"],
  ["length", "height", "लंबाई", "ऊंचाई", "0.7", "इन्फैंटोमीटर", "24"],
];

function expandQueryTokens(tokens) {
  const expanded = new Set(tokens);
  for (const group of SYNONYM_GROUPS) {
    if (group.some((term) => tokens.has(term))) {
      for (const term of group) expanded.add(term);
    }
  }
  return expanded;
}

export function tokenizeHindiEnglish(text = "") {
  const cleaned = String(text)
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}._-]+/gu, " ")
    .trim();
  if (!cleaned) return new Set();
  const stopWords = new Set(["क्या", "कैसे", "कब", "को", "में", "से", "है", "हैं", "और", "का", "की", "के", "what", "how", "when", "the", "is", "are", "for", "and", "to", "in"]);
  const parts = cleaned.split(/\s+/).filter((t) => t.length >= 2 && !stopWords.has(t));
  return new Set(parts);
}

/**
 * Offline keyword + domain-synonym similarity search over curated KB snippets.
 * Enforces similarity_gate (0.42) so out-of-scope questions safely refuse instead of hallucinating.
 */
export function searchOfflineKb(question = "", snippets = guidelineKb, opts = {}) {
  const gate = Number(opts.similarityGate ?? getThreshold("poochhiye", "similarity_gate", THRESHOLDS.poochhiye.similarity_gate));
  const maxSnippets = Number(opts.maxSnippets ?? getThreshold("poochhiye", "max_snippets", THRESHOLDS.poochhiye.max_snippets));
  const earlyFeeding = EARLY_FEEDING_QUESTION.test(question.trim().replace(/\s+/g, " "));
  const earlyFeedingSnippet = earlyFeeding && guidelineKb.find(({ chunk_id }) => chunk_id === "KB_15_IYCF_EBF");
  const rawTokens = tokenizeHindiEnglish(question);
  if (rawTokens.size === 0) {
    return {
      grounded: false,
      refused: true,
      mode: "OFFLINE_KB",
      answer_hi: POOCHHIYE_REFUSAL_HI,
      answer_en: POOCHHIYE_REFUSAL_EN,
      citations: [],
    };
  }

  const qExpanded = expandQueryTokens(rawTokens);
  const scored = earlyFeedingSnippet ? [{ ...earlyFeedingSnippet, score: 1 }] : [];

  for (const row of earlyFeedingSnippet ? [] : snippets || []) {
    const snippetText = `${row.topic || ""} ${row.title_hi || ""} ${row.content_hi || ""} ${row.age_band || ""}`;
    const docTokens = tokenizeHindiEnglish(snippetText);
    if (docTokens.size === 0) continue;

    let exactHits = 0;
    let synHits = 0;
    for (const tok of rawTokens) {
      if (docTokens.has(tok) || [...docTokens].some((dt) => dt.includes(tok) || tok.includes(dt))) {
        exactHits += 1;
      }
    }
    for (const tok of qExpanded) {
      if (docTokens.has(tok) || [...docTokens].some((dt) => dt.includes(tok))) {
        synHits += 1;
      }
    }

    if (exactHits === 0 && synHits === 0) continue;
    // Normalized overlap score scaled smoothly into [0, 1] comparable to embedding gate 0.42
    const directRatio = exactHits / Math.max(1, rawTokens.size);
    const synRatio = synHits / Math.max(2, Math.min(rawTokens.size * 2.5, 6));
    const score = Number(Math.min(1, directRatio * 0.72 + synRatio * 0.48).toFixed(4));
    if (score >= gate) {
      scored.push({
        ...row,
        chunk_id: row.chunk_id || row.snippet_id,
        score,
      });
    }
  }

  scored.sort((a, b) => b.score - a.score);
  const top = scored.slice(0, maxSnippets);

  if (top.length === 0) {
    return {
      grounded: false,
      refused: true,
      mode: "OFFLINE_KB",
      answer_hi: POOCHHIYE_REFUSAL_HI,
      answer_en: POOCHHIYE_REFUSAL_EN,
      citations: [],
    };
  }

  return {
    grounded: true,
    refused: false,
    mode: "OFFLINE_KB",
    answer_hi: top[0].content_hi,
    answer_en: top[0].content_en || top[0].content_hi,
    citations: top,
  };
}

export async function askPoochhiye({ question, session = null, snippets = guidelineKb } = {}) {
  const q = String(question || "").trim();
  if (!q) {
    return {
      grounded: false,
      refused: true,
      mode: "EMPTY",
      answer_hi: POOCHHIYE_REFUSAL_HI,
      answer_en: POOCHHIYE_REFUSAL_EN,
      citations: [],
    };
  }

  if (typeof navigator !== "undefined" && navigator.onLine) {
    try {
      const token = await getAuthToken(session);
      const res = await fetch(apiUrl("/api/v1/qa/poochhiye"), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({ question: q }),
      });
      if (res.ok) {
        const data = await res.json();
        return {
          grounded: Boolean(data.grounded),
          refused: Boolean(data.refused),
          mode: data.mode,
          answer_hi: data.answer_hi || POOCHHIYE_REFUSAL_HI,
          answer_en: data.answer_en || data.answer_hi || POOCHHIYE_REFUSAL_EN,
          citations: data.citations || [],
        };
      }
    } catch {
      // Offline / backend endpoint not yet ready -> fallback cleanly to offline KB search
    }
  }

  return searchOfflineKb(q, snippets);
}
