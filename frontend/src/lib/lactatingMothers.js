const STORAGE_KEY = "nk_lactating_mothers_v1";

export const POSTPARTUM_DANGER_SIGN_DEFS = [
  {
    key: "heavy_bleeding_or_foul_discharge",
    labelEn: "Heavy bleeding or foul-smelling discharge",
    labelHi: "अधिक रक्तस्राव या दुर्गंधयुक्त स्राव",
  },
  {
    key: "high_fever",
    labelEn: "High fever",
    labelHi: "तेज़ बुखार",
  },
  {
    key: "mastitis_breast_swelling",
    labelEn: "Painful, red, or swollen breast (mastitis)",
    labelHi: "स्तन में दर्द, लालिमा या सूजन (मैस्टाइटिस)",
  },
  {
    key: "severe_dizziness_or_breathlessness",
    labelEn: "Severe dizziness, weakness, or breathlessness",
    labelHi: "तेज़ चक्कर, कमजोरी या सांस फूलना",
  },
  {
    key: "persistent_sadness_or_distress",
    labelEn: "Persistent sadness / emotional distress check",
    labelHi: "लगातार उदासी / मानसिक तनाव",
  },
];

export const LACTATION_ISSUE_DEFS = [
  {
    key: "latching_difficulty",
    labelEn: "Latching difficulty",
    labelHi: "स्तनपान पकड़ने में कठिनाई",
  },
  {
    key: "low_milk_supply_perception",
    labelEn: "Low milk supply perception",
    labelHi: "दूध कम आने की चिंता",
  },
  {
    key: "engorgement_or_cracked_nipples",
    labelEn: "Engorgement / cracked nipples",
    labelHi: "स्तन में जकड़न / फटे निप्पल",
  },
];

export const PNC_VISIT_KEYS = [
  { key: "day1", label: "Day 1" },
  { key: "day3", label: "Day 3" },
  { key: "day7", label: "Day 7" },
  { key: "day14", label: "Day 14" },
  { key: "day21", label: "Day 21" },
  { key: "day28", label: "Day 28" },
  { key: "day42", label: "Day 42" },
];

export const SEED_LACTATING_MOTHERS = [
  {
    id: "lm-001",
    name: "Meera Devi",
    name_hi: "मीरा देवी",
    delivery_date: "2026-11-29",
    postpartum_days: 9,
    delivery_type: "Normal",
    delivery_place: "Home",
    linked_child_id: null,
    linked_child_name: "Baby Aarav",
    linked_child_age_months: 0,
    hb_g_dl: 8.4,
    weight_kg: 47.0,
    maternal_muac_cm: 22.4,
    bp_systolic: 116,
    bp_diastolic: 74,
    pnc_visits: {
      day1: { completed: true, date: "2026-11-30", overdue: false },
      day3: { completed: true, date: "2026-12-02", overdue: false },
      day7: { completed: false, date: null, overdue: true },
      day14: { completed: false, date: null, overdue: false },
      day21: { completed: false, date: null, overdue: false },
      day28: { completed: false, date: null, overdue: false },
      day42: { completed: false, date: null, overdue: false },
    },
    early_initiation_1hr: "No",
    ebf_status: "Active",
    lactation_issues: ["latching_difficulty"],
    postpartum_ifa_adherent: true,
    postpartum_calcium_adherent: false,
    thr_status: "Pending",
    extra_meal_hydration_counselled: true,
    danger_signs: {
      heavy_bleeding_or_foul_discharge: true,
      high_fever: true,
      mastitis_breast_swelling: false,
      severe_dizziness_or_breathlessness: false,
      persistent_sadness_or_distress: false,
    },
  },
  {
    id: "lm-002",
    name: "Pooja Sharma",
    name_hi: "पूजा शर्मा",
    delivery_date: "2026-10-08",
    postpartum_days: 61,
    delivery_type: "C-Section",
    delivery_place: "Hospital",
    linked_child_id: null,
    linked_child_name: "Diya Sharma",
    linked_child_age_months: 2,
    hb_g_dl: 9.2,
    weight_kg: 51.5,
    maternal_muac_cm: 23.8,
    bp_systolic: 118,
    bp_diastolic: 78,
    pnc_visits: {
      day1: { completed: true, date: "2026-10-09", overdue: false },
      day3: { completed: true, date: "2026-10-11", overdue: false },
      day7: { completed: true, date: "2026-10-15", overdue: false },
      day14: { completed: true, date: "2026-10-22", overdue: false },
      day21: { completed: true, date: "2026-10-29", overdue: false },
      day28: { completed: true, date: "2026-11-05", overdue: false },
      day42: { completed: false, date: null, overdue: true },
    },
    early_initiation_1hr: "Yes",
    ebf_status: "Mixed feeding",
    lactation_issues: ["low_milk_supply_perception"],
    postpartum_ifa_adherent: true,
    postpartum_calcium_adherent: true,
    thr_status: "Received",
    extra_meal_hydration_counselled: true,
    danger_signs: {
      heavy_bleeding_or_foul_discharge: false,
      high_fever: false,
      mastitis_breast_swelling: false,
      severe_dizziness_or_breathlessness: false,
      persistent_sadness_or_distress: false,
    },
  },
  {
    id: "lm-003",
    name: "Savita Kumari",
    name_hi: "सविता कुमारी",
    delivery_date: "2026-11-20",
    postpartum_days: 18,
    delivery_type: "Normal",
    delivery_place: "Hospital",
    linked_child_id: null,
    linked_child_name: "Rohan Kumar",
    linked_child_age_months: 1,
    hb_g_dl: 6.6,
    weight_kg: 45.2,
    maternal_muac_cm: 21.9,
    bp_systolic: 144,
    bp_diastolic: 92,
    pnc_visits: {
      day1: { completed: true, date: "2026-11-21", overdue: false },
      day3: { completed: true, date: "2026-11-23", overdue: false },
      day7: { completed: true, date: "2026-11-27", overdue: false },
      day14: { completed: false, date: null, overdue: true },
      day21: { completed: false, date: null, overdue: false },
      day28: { completed: false, date: null, overdue: false },
      day42: { completed: false, date: null, overdue: false },
    },
    early_initiation_1hr: "Yes",
    ebf_status: "Active",
    lactation_issues: [],
    postpartum_ifa_adherent: false,
    postpartum_calcium_adherent: false,
    thr_status: "Pending",
    extra_meal_hydration_counselled: false,
    danger_signs: {
      heavy_bleeding_or_foul_discharge: false,
      high_fever: false,
      mastitis_breast_swelling: false,
      severe_dizziness_or_breathlessness: true,
      persistent_sadness_or_distress: false,
    },
  },
  {
    id: "lm-004",
    name: "Rekha Yadav",
    name_hi: "रेखा यादव",
    delivery_date: "2026-08-10",
    postpartum_days: 120,
    delivery_type: "Normal",
    delivery_place: "Hospital",
    linked_child_id: null,
    linked_child_name: "Kavya Yadav",
    linked_child_age_months: 4,
    hb_g_dl: 11.6,
    weight_kg: 53.0,
    maternal_muac_cm: 24.5,
    bp_systolic: 114,
    bp_diastolic: 74,
    pnc_visits: {
      day1: { completed: true, date: "2026-08-11", overdue: false },
      day3: { completed: true, date: "2026-08-13", overdue: false },
      day7: { completed: true, date: "2026-08-17", overdue: false },
      day14: { completed: true, date: "2026-08-24", overdue: false },
      day21: { completed: true, date: "2026-08-31", overdue: false },
      day28: { completed: true, date: "2026-09-07", overdue: false },
      day42: { completed: true, date: "2026-09-21", overdue: false },
    },
    early_initiation_1hr: "Yes",
    ebf_status: "Active",
    lactation_issues: [],
    postpartum_ifa_adherent: true,
    postpartum_calcium_adherent: true,
    thr_status: "Received",
    extra_meal_hydration_counselled: true,
    danger_signs: {
      heavy_bleeding_or_foul_discharge: false,
      high_fever: false,
      mastitis_breast_swelling: false,
      severe_dizziness_or_breathlessness: false,
      persistent_sadness_or_distress: false,
    },
  },
];

export function formatPostpartumAge(days) {
  const n = Number(days ?? 0);
  if (n < 42) return `Day ${n} postpartum`;
  const months = Math.max(1, Math.round(n / 30));
  return `${months} mo postpartum`;
}

export function computeLactatingTriage(mother) {
  const days = Number(mother?.postpartum_days ?? 0);
  const postpartumAgeLabel = formatPostpartumAge(days);

  const dangerSigns = mother?.danger_signs || {};
  const activeDangerSigns = POSTPARTUM_DANGER_SIGN_DEFS.filter((d) => Boolean(dangerSigns[d.key]));
  const hasDangerSign = activeDangerSigns.length > 0;

  const hb = Number(mother?.hb_g_dl ?? 11);
  const muac = Number(mother?.maternal_muac_cm ?? 23);
  const bpSys = Number(mother?.bp_systolic ?? 120);
  const bpDia = Number(mother?.bp_diastolic ?? 80);
  const highBpWithin6Wks = days <= 42 && (bpSys >= 140 || bpDia >= 90);
  const ebfStatus = mother?.ebf_status || "Active";
  const lactationIssues = Array.isArray(mother?.lactation_issues) ? mother.lactation_issues : [];

  const pncVisits = mother?.pnc_visits || {};
  const overduePnc = Object.entries(pncVisits)
    .filter(([, v]) => v && v.overdue && !v.completed)
    .map(([k]) => k);

  const missedSupplements =
    !mother?.postpartum_ifa_adherent ||
    !mother?.postpartum_calcium_adherent ||
    mother?.thr_status === "Pending" ||
    mother?.thr_status === "Stockout";

  let anemiaLevel = "Normal";
  if (hb < 7) anemiaLevel = "Severe";
  else if (hb < 11) anemiaLevel = "Mild/Moderate";

  const lowMuac = muac < 23;

  let status = "Healthy";
  let tier = "GREEN";
  let previewEn = `${postpartumAgeLabel} · Exclusive breastfeeding · THR received.`;
  let previewHi = `${postpartumAgeLabel} · केवल स्तनपान · THR प्राप्त।`;

  if (hasDangerSign || hb < 7 || highBpWithin6Wks || ebfStatus === "Stopped") {
    status = "Urgent";
    tier = "RED";
    if (dangerSigns.high_fever && dangerSigns.heavy_bleeding_or_foul_discharge) {
      previewEn = `${postpartumAgeLabel} · High fever & heavy bleeding — Urgent PNC referral.`;
      previewHi = `${postpartumAgeLabel} · तेज़ बुखार व अधिक रक्तस्राव — तुरंत PNC रेफरल।`;
    } else if (hasDangerSign) {
      previewEn = `${postpartumAgeLabel} · ${activeDangerSigns[0].labelEn} — Urgent PNC referral.`;
      previewHi = `${postpartumAgeLabel} · ${activeDangerSigns[0].labelHi} — तुरंत PNC रेफरल।`;
    } else if (hb < 7) {
      previewEn = `${postpartumAgeLabel} · Hb ${hb.toFixed(1)} g/dL — Severe postpartum anemia.`;
      previewHi = `${postpartumAgeLabel} · Hb ${hb.toFixed(1)} g/dL — गंभीर प्रसवोत्तर एनीमिया।`;
    } else if (highBpWithin6Wks) {
      previewEn = `${postpartumAgeLabel} · BP ${bpSys}/${bpDia} mmHg — Urgent postpartum BP referral.`;
      previewHi = `${postpartumAgeLabel} · BP ${bpSys}/${bpDia} — उच्च रक्तचाप रेफरल।`;
    } else {
      previewEn = `${postpartumAgeLabel} · Breastfeeding stopped — Urgent feeding support.`;
      previewHi = `${postpartumAgeLabel} · स्तनपान बंद — तुरंत सहायता आवश्यक।`;
    }
  } else if (
    (hb >= 7 && hb < 11) ||
    overduePnc.length > 0 ||
    lactationIssues.length > 0 ||
    ebfStatus === "Mixed feeding" ||
    lowMuac ||
    missedSupplements
  ) {
    status = "Watch";
    tier = "YELLOW";
    const notesEn = [];
    const notesHi = [];
    if (hb >= 7 && hb < 11) {
      notesEn.push(`Hb ${hb.toFixed(1)} g/dL`);
      notesHi.push(`Hb ${hb.toFixed(1)} g/dL`);
    }
    if (lactationIssues.length > 0 || ebfStatus === "Mixed feeding") {
      notesEn.push("Breastfeeding difficulty reported");
      notesHi.push("स्तनपान में कठिनाई");
    }
    if (lowMuac) {
      notesEn.push(`MUAC ${muac.toFixed(1)} cm`);
      notesHi.push(`MUAC ${muac.toFixed(1)} cm`);
    }
    if (overduePnc.length > 0) {
      notesEn.push("PNC visit overdue");
      notesHi.push("PNC विज़िट बकाया");
    }
    if (missedSupplements) {
      notesEn.push("IFA/THR pending");
      notesHi.push("IFA/THR बकाया");
    }
    previewEn = `${postpartumAgeLabel} · ${notesEn.slice(0, 2).join(" · ")}.`;
    previewHi = `${postpartumAgeLabel} · ${notesHi.slice(0, 2).join(" · ")}।`;
  }

  return {
    postpartumAgeLabel,
    status,
    tier,
    anemiaLevel,
    lowMuac,
    highBpWithin6Wks,
    hasDangerSign,
    activeDangerSigns,
    overduePnc,
    previewEn,
    previewHi,
  };
}

const TIER_ORDER = { RED: 0, YELLOW: 1, GREEN: 2 };

export function filterAndSortLactatingMothers(mothers, filterTier = "ALL", searchQuery = "") {
  const q = String(searchQuery || "").trim().toLowerCase();
  const normalizedFilter = String(filterTier || "ALL").toUpperCase();

  return (mothers || [])
    .map((mother) => ({ mother, triage: computeLactatingTriage(mother) }))
    .filter(({ mother, triage }) => {
      if (normalizedFilter !== "ALL" && triage.tier !== normalizedFilter) return false;
      if (!q) return true;
      const en = String(mother.name || "").toLowerCase();
      const hi = String(mother.name_hi || "").toLowerCase();
      return en.includes(q) || hi.includes(q);
    })
    .sort((a, b) => (TIER_ORDER[a.triage.tier] ?? 9) - (TIER_ORDER[b.triage.tier] ?? 9));
}

export function loadLactatingMothers() {
  try {
    if (typeof localStorage !== "undefined") {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      }
    }
  } catch {
    // Fallback to seed data when storage is unavailable
  }
  return structuredClone(SEED_LACTATING_MOTHERS);
}

export function saveLactatingMothers(list) {
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
    }
  } catch {
    // Ignore storage quota errors in offline mode
  }
}
