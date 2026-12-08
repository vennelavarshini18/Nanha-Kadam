import guidelineKb from "../../../content/guideline_kb.json" with { type: "json" };
import { askPoochhiye, searchOfflineKb } from "./poochhiye.js";
import { apiUrl, getAuthToken } from "./syncClient.js";
import { parseHindiVoiceUtterance } from "./riskEngine.js";

const PRACTICE_GUIDELINES = {
  ABHYAS_01_MEASURE: "KB_08_WHO_LENGTH_VS_HEIGHT",
  ABHYAS_02_MUAC_RED: "KB_10_WHO_MUAC_AGE",
  ABHYAS_03_FLATLINE: "KB_12_WHO_VELOCITY_FLATLINE",
  ABHYAS_04_COUNSELLING: "KB_16_IYCF_COMP_FEED",
  ABHYAS_05_VACCINE: "KB_19_UIP_PRIMARY_SERIES",
  ABHYAS_06_CLOSURE: "KB_06_NRC_FOLLOWUP",
  ABHYAS_07_OEDEMA: "KB_11_WHO_OEDEMA_CHECK",
};

export async function getPracticeHint(caseId, session) {
  const snippet = guidelineKb.find((row) => row.chunk_id === PRACTICE_GUIDELINES[caseId]);
  if (!snippet) return null;
  // The server receives a curated topic only. Practice answers stay on the device.
  const question = snippet.title_hi;
  const local = searchOfflineKb(question, [snippet], { similarityGate: 0.42, maxSnippets: 1 });
  if (!local.grounded) return null;
  if (session && typeof navigator !== "undefined" && navigator.onLine) {
    const online = await askPoochhiye({ question, session, snippets: [snippet] });
    if (online.grounded && online.citations?.some((row) => row.chunk_id === snippet.chunk_id)) return online;
  }
  return local;
}

export async function fetchPracticeRecommendations(session, asof, signal) {
  const token = await getAuthToken(session);
  const response = await fetch(apiUrl(`/api/v1/readiness/me?asof=${encodeURIComponent(asof)}`), {
    signal,
    headers: { Authorization: `Bearer ${token}` },
  });
  return response.ok ? (await response.json()).recommended_cases || [] : [];
}

export function checkPracticeTranscript(transcript) {
  const text = transcript.replace(/[०-९]/g, (digit) => String(digit.charCodeAt(0) - 0x0966));
  const result = parseHindiVoiceUtterance(text);
  const fields = {
    weight_kg: result.weight_kg >= 1 && result.weight_kg <= 35 ? result.weight_kg : null,
    len_ht_cm: result.len_ht_cm >= 40 && result.len_ht_cm <= 130 ? result.len_ht_cm : null,
    muac_cm: result.muac_cm >= 7 && result.muac_cm <= 25 ? result.muac_cm : null,
  };
  return { fields, unclear_fields: Object.keys(fields).filter((key) => fields[key] == null) };
}
