import sunaiyeScripts from "../../../content/sunaiye_scripts.json" with { type: "json" };
import { apiUrl, getAuthToken } from "./syncClient.js";

/**
 * Select the most relevant curated Sunaiye script for a child/action/trigger context.
 */
export function selectSunaiyeScript({
  actionCode = "",
  trigger = "",
  ageBand = "6_24M",
  child = null,
} = {}) {
  const list = Array.isArray(sunaiyeScripts) ? sunaiyeScripts : [];
  if (list.length === 0) return null;

  const trig = `${actionCode} ${trigger}`.toUpperCase();
  const byTag = (tag) => list.find((s) => s.condition_tag === tag);
  const byId = (id) => list.find((s) => s.script_id === id);

  if (trig.includes("DIARRHOEA")) return byTag("DIARRHOEA_RECOVERY") || list[0];
  if (trig.includes("SAM") || trig.includes("NRC") || trig.includes("OEDEMA") || trig.includes("RED")) {
    return byTag("SAM_NRC_REFERRAL") || list[0];
  }
  if (trig.includes("FLATLINE")) return byTag("WEIGHT_FLATLINE") || list[0];
  if (trig.includes("MISSED_VACCINE") || trig.includes("VACCINE")) {
    return byTag("IMMUNIZATION_ADHERENCE") || list[0];
  }
  if (trig.includes("HCM") || ageBand === "36_72M") {
    return byTag("HCM_ATTENDANCE_NUTRITION") || list[0];
  }
  if (ageBand === "0_6M") {
    if (child?.lbw) return byTag("LBW_CARE") || byId("SUN_01_EBF_0_6M") || list[0];
    return byId("SUN_01_EBF_0_6M") || list[0];
  }
  if (trig.includes("SILENT_DROPOFF") || trig.includes("MAM") || ageBand === "6_24M") {
    return byId("SUN_02_COMP_FEED_6_8M") || byTag("WEIGHT_FLATLINE") || list[0];
  }
  return byTag("HYGIENE_SAFE_WATER") || list[0];
}

export async function fetchAudioManifest(session = null) {
  if (typeof navigator !== "undefined" && !navigator.onLine) return {};
  try {
    const token = await getAuthToken(session);
    const res = await fetch(apiUrl("/api/v1/content/audio_manifest"), {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    if (!res.ok) return {};
    const data = await res.json();
    const assets = Array.isArray(data) ? data : data?.assets || [];
    const map = {};
    for (const a of assets) {
      if (a.audio_id || a.script_id) {
        map[a.audio_id || a.script_id] = a;
      }
    }
    return map;
  } catch {
    return {};
  }
}
