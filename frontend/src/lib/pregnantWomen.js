const STORAGE_KEY = "nk_pregnant_women_v1";

export const DANGER_SIGN_DEFS = [
  {
    key: "vaginal_bleeding_or_leak",
    labelEn: "Vaginal bleeding or fluid leak",
    labelHi: "योनि से रक्तस्राव या पानी रिसाव",
  },
  {
    key: "severe_headache_or_blurred_vision",
    labelEn: "Severe headache / blurred vision",
    labelHi: "तेज़ सिरदर्द / धुंधला दिखना",
  },
  {
    key: "face_or_hand_swelling",
    labelEn: "Swelling of face or hands",
    labelHi: "चेहरे या हाथों में सूजन",
  },
  {
    key: "reduced_fetal_movement",
    labelEn: "Reduced fetal movement",
    labelHi: "शिशु की हलचल में कमी",
  },
  {
    key: "high_fever_or_abdominal_pain",
    labelEn: "High fever or severe abdominal pain",
    labelHi: "तेज़ बुखार या पेट में गंभीर दर्द",
  },
];

export const SEED_PREGNANT_WOMEN = [
  {
    id: "pw-001",
    name: "Sunita Devi",
    name_hi: "सुनीता देवी",
    age: 24,
    height_cm: 152,
    lmp_date: "2026-05-25",
    edd_date: "2027-03-01",
    gestational_weeks: 28,
    trimester: "3rd",
    hrp_flags: ["previous C-section/miscarriage"],
    weight_history: [
      { date: "2026-09-10", weight_kg: 49.5 },
      { date: "2026-10-10", weight_kg: 50.8 },
      { date: "2026-11-10", weight_kg: 51.6 },
      { date: "2026-12-05", weight_kg: 52.3 },
    ],
    monthly_weight_gain_kg: 0.7,
    hb_g_dl: 6.8,
    bp_systolic: 118,
    bp_diastolic: 76,
    blood_sugar_mg_dl: 98,
    anc_visits: {
      anc1: { completed: true, date: "2026-08-02", overdue: false },
      anc2: { completed: true, date: "2026-10-05", overdue: false },
      anc3: { completed: false, date: null, overdue: true },
      anc4: { completed: false, date: null, overdue: false },
    },
    td_vaccine: { status: "Td2", date: "2026-10-05", overdue: false },
    ifa_tablets_received: 90,
    ifa_adherent: false,
    calcium_adherent: true,
    thr_status: "Received",
    danger_signs: {
      vaginal_bleeding_or_leak: false,
      severe_headache_or_blurred_vision: false,
      face_or_hand_swelling: false,
      reduced_fetal_movement: false,
      high_fever_or_abdominal_pain: false,
    },
    delivery_hospital: "CHC Biswanath",
    emergency_transport: "108",
    asha_name: "Meena Kumari",
    asha_phone: "9876501122",
  },
  {
    id: "pw-002",
    name: "Kavita Verma",
    name_hi: "कविता वर्मा",
    age: 36,
    height_cm: 143,
    lmp_date: "2026-04-27",
    edd_date: "2027-02-01",
    gestational_weeks: 32,
    trimester: "3rd",
    hrp_flags: ["age < 18 or > 35", "height < 145 cm"],
    weight_history: [
      { date: "2026-09-01", weight_kg: 54.0 },
      { date: "2026-10-01", weight_kg: 55.4 },
      { date: "2026-11-01", weight_kg: 56.9 },
      { date: "2026-12-01", weight_kg: 58.3 },
    ],
    monthly_weight_gain_kg: 1.4,
    hb_g_dl: 10.2,
    bp_systolic: 146,
    bp_diastolic: 94,
    blood_sugar_mg_dl: 112,
    anc_visits: {
      anc1: { completed: true, date: "2026-07-15", overdue: false },
      anc2: { completed: true, date: "2026-09-18", overdue: false },
      anc3: { completed: true, date: "2026-11-10", overdue: false },
      anc4: { completed: false, date: null, overdue: false },
    },
    td_vaccine: { status: "Td2", date: "2026-09-18", overdue: false },
    ifa_tablets_received: 120,
    ifa_adherent: true,
    calcium_adherent: true,
    thr_status: "Received",
    danger_signs: {
      vaginal_bleeding_or_leak: false,
      severe_headache_or_blurred_vision: false,
      face_or_hand_swelling: true,
      reduced_fetal_movement: false,
      high_fever_or_abdominal_pain: false,
    },
    delivery_hospital: "District Hospital Sitapur",
    emergency_transport: "108",
    asha_name: "Rekha Sharma",
    asha_phone: "9876502233",
  },
  {
    id: "pw-003",
    name: "Priya Yadav",
    name_hi: "प्रिया यादव",
    age: 22,
    height_cm: 154,
    lmp_date: "2026-07-20",
    edd_date: "2027-04-26",
    gestational_weeks: 20,
    trimester: "2nd",
    hrp_flags: [],
    weight_history: [
      { date: "2026-10-05", weight_kg: 46.2 },
      { date: "2026-11-05", weight_kg: 47.0 },
      { date: "2026-12-05", weight_kg: 47.8 },
    ],
    monthly_weight_gain_kg: 0.8,
    hb_g_dl: 9.8,
    bp_systolic: 114,
    bp_diastolic: 72,
    blood_sugar_mg_dl: 91,
    anc_visits: {
      anc1: { completed: true, date: "2026-09-22", overdue: false },
      anc2: { completed: false, date: null, overdue: true },
      anc3: { completed: false, date: null, overdue: false },
      anc4: { completed: false, date: null, overdue: false },
    },
    td_vaccine: { status: "Td1", date: "2026-09-22", overdue: true },
    ifa_tablets_received: 60,
    ifa_adherent: false,
    calcium_adherent: true,
    thr_status: "Pending",
    danger_signs: {
      vaginal_bleeding_or_leak: false,
      severe_headache_or_blurred_vision: false,
      face_or_hand_swelling: false,
      reduced_fetal_movement: false,
      high_fever_or_abdominal_pain: false,
    },
    delivery_hospital: "PHC Rampur",
    emergency_transport: "108",
    asha_name: "Seema Patel",
    asha_phone: "9876503344",
  },
  {
    id: "pw-004",
    name: "Anjali Patel",
    name_hi: "अंजलि पटेल",
    age: 25,
    height_cm: 156,
    lmp_date: "2026-08-17",
    edd_date: "2027-05-24",
    gestational_weeks: 16,
    trimester: "2nd",
    hrp_flags: [],
    weight_history: [
      { date: "2026-10-12", weight_kg: 50.0 },
      { date: "2026-11-12", weight_kg: 51.3 },
      { date: "2026-12-06", weight_kg: 52.6 },
    ],
    monthly_weight_gain_kg: 1.3,
    hb_g_dl: 11.4,
    bp_systolic: 112,
    bp_diastolic: 74,
    blood_sugar_mg_dl: 88,
    anc_visits: {
      anc1: { completed: true, date: "2026-10-18", overdue: false },
      anc2: { completed: true, date: "2026-12-02", overdue: false },
      anc3: { completed: false, date: null, overdue: false },
      anc4: { completed: false, date: null, overdue: false },
    },
    td_vaccine: { status: "Td2", date: "2026-12-02", overdue: false },
    ifa_tablets_received: 90,
    ifa_adherent: true,
    calcium_adherent: true,
    thr_status: "Received",
    danger_signs: {
      vaginal_bleeding_or_leak: false,
      severe_headache_or_blurred_vision: false,
      face_or_hand_swelling: false,
      reduced_fetal_movement: false,
      high_fever_or_abdominal_pain: false,
    },
    delivery_hospital: "PHC Rampur",
    emergency_transport: "108",
    asha_name: "Meena Kumari",
    asha_phone: "9876501122",
  },
];

export function computePregnantTriage(woman) {
  const dangerSigns = woman?.danger_signs || {};
  const activeDangerSigns = DANGER_SIGN_DEFS.filter((d) => Boolean(dangerSigns[d.key]));
  const hasDangerSign = activeDangerSigns.length > 0;

  const hb = Number(woman?.hb_g_dl ?? 11);
  const bpSys = Number(woman?.bp_systolic ?? 120);
  const bpDia = Number(woman?.bp_diastolic ?? 80);
  const preEclampsia = bpSys >= 140 || bpDia >= 90;

  const hrpFlags = Array.isArray(woman?.hrp_flags) ? woman.hrp_flags : [];
  const ancVisits = woman?.anc_visits || {};
  const overdueAnc = Object.entries(ancVisits)
    .filter(([, v]) => v && v.overdue && !v.completed)
    .map(([k]) => k.toUpperCase().replace("ANC", "ANC-"));

  const tdOverdue = Boolean(woman?.td_vaccine?.overdue);
  const trimester = woman?.trimester || "1st";
  const wtGain = Number(woman?.monthly_weight_gain_kg ?? 0);
  const lowWeightGain = (trimester === "2nd" || trimester === "3rd") && wtGain < 1;

  const ifaMissed = !woman?.ifa_adherent;
  const thrMissed = woman?.thr_status === "Pending" || woman?.thr_status === "Stockout";

  let anemiaLevel = "Normal";
  if (hb < 7) anemiaLevel = "Severe";
  else if (hb < 11) anemiaLevel = "Mild/Moderate";

  const weeks = woman?.gestational_weeks ?? 0;
  const triLabel = `${trimester} Tri`;

  let status = "Healthy";
  let tier = "GREEN";
  let previewEn = `${weeks} wks (${triLabel}) · Hb ${hb.toFixed(1)} g/dL · IFA & THR on track.`;
  let previewHi = `${weeks} सप्ताह (${triLabel}) · Hb ${hb.toFixed(1)} g/dL · IFA व THR नियमित।`;

  if (hasDangerSign || hb < 7 || preEclampsia || (hrpFlags.length > 0 && overdueAnc.length > 0)) {
    status = "Urgent";
    tier = "RED";
    if (hb < 7) {
      previewEn = `${weeks} wks (${triLabel}) · Hb ${hb.toFixed(1)} g/dL — Severe anemia, refer to PHC.`;
      previewHi = `${weeks} सप्ताह (${triLabel}) · Hb ${hb.toFixed(1)} g/dL — गंभीर एनीमिया, PHC रेफर करें।`;
    } else if (hasDangerSign) {
      previewEn = `${weeks} wks (${triLabel}) · ${activeDangerSigns[0].labelEn} — Refer to PHC.`;
      previewHi = `${weeks} सप्ताह (${triLabel}) · ${activeDangerSigns[0].labelHi} — PHC रेफर करें।`;
    } else if (preEclampsia) {
      previewEn = `${weeks} wks (${triLabel}) · BP ${bpSys}/${bpDia} mmHg — Pre-eclampsia risk, refer to PHC.`;
      previewHi = `${weeks} सप्ताह (${triLabel}) · BP ${bpSys}/${bpDia} — उच्च रक्तचाप जोखिम, PHC रेफर करें।`;
    } else {
      previewEn = `${weeks} wks (${triLabel}) · HRP with ${overdueAnc[0]} overdue — refer to PHC.`;
      previewHi = `${weeks} सप्ताह (${triLabel}) · उच्च जोखिम व ${overdueAnc[0]} बकाया — PHC रेफर करें।`;
    }
  } else if (
    (hb >= 7 && hb < 11) ||
    overdueAnc.length > 0 ||
    tdOverdue ||
    lowWeightGain ||
    ifaMissed ||
    thrMissed
  ) {
    status = "Watch";
    tier = "YELLOW";
    const notesEn = [];
    const notesHi = [];
    if (overdueAnc.length > 0) {
      notesEn.push(`${overdueAnc[0]} overdue`);
      notesHi.push(`${overdueAnc[0]} बकाया`);
    }
    if (lowWeightGain) {
      notesEn.push("Low weight gain");
      notesHi.push("कम वजन बढ़ना");
    }
    if (hb >= 7 && hb < 11) {
      notesEn.push(`Hb ${hb.toFixed(1)} g/dL`);
      notesHi.push(`Hb ${hb.toFixed(1)} g/dL`);
    }
    if (tdOverdue) {
      notesEn.push("Td overdue");
      notesHi.push("Td टीका बकाया");
    }
    if (ifaMissed || thrMissed) {
      notesEn.push("IFA/THR pending");
      notesHi.push("IFA/THR बकाया");
    }
    previewEn = `${weeks} wks (${triLabel}) · ${notesEn.slice(0, 2).join(" · ")}.`;
    previewHi = `${weeks} सप्ताह (${triLabel}) · ${notesHi.slice(0, 2).join(" · ")}।`;
  }

  return {
    status,
    tier,
    anemiaLevel,
    preEclampsia,
    lowWeightGain,
    hasDangerSign,
    activeDangerSigns,
    overdueAnc,
    previewEn,
    previewHi,
  };
}

const TIER_ORDER = { RED: 0, YELLOW: 1, GREEN: 2 };

export function filterAndSortPregnantWomen(women, filterTier = "ALL", searchQuery = "") {
  const q = String(searchQuery || "").trim().toLowerCase();
  const normalizedFilter = String(filterTier || "ALL").toUpperCase();

  return (women || [])
    .map((woman) => ({ woman, triage: computePregnantTriage(woman) }))
    .filter(({ woman, triage }) => {
      if (normalizedFilter !== "ALL" && triage.tier !== normalizedFilter) return false;
      if (!q) return true;
      const en = String(woman.name || "").toLowerCase();
      const hi = String(woman.name_hi || "").toLowerCase();
      return en.includes(q) || hi.includes(q);
    })
    .sort((a, b) => (TIER_ORDER[a.triage.tier] ?? 9) - (TIER_ORDER[b.triage.tier] ?? 9));
}

export function loadPregnantWomen() {
  try {
    if (typeof localStorage !== "undefined") {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      }
    }
  } catch {
    // Fallback to seed data when storage is unavailable or corrupted
  }
  return structuredClone(SEED_PREGNANT_WOMEN);
}

export function savePregnantWomen(list) {
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
    }
  } catch {
    // Ignore storage quota errors in offline mode
  }
}
