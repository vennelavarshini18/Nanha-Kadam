import abhyasData from "../../../content/abhyas_cases.json" with { type: "json" };
import { buildSyncMeta, createId, db, ID_PREFIXES } from "../db/dexie.js";
import {
  ageDaysFromDob,
  ageMonthsFromDob,
  estimateApproxWfhZ,
  evaluateChildRisk,
  validateMeasurementPlausibility,
} from "./riskEngine.js";
import { resolveUserId } from "./syncClient.js";
import { evaluateChildSchedule } from "./vaccines.js";

const PRACTICE_ASOF = "2026-10-15";

const JSON_CASE_BY_ID = Object.fromEntries(
  (abhyasData?.practice_cases || []).map((c) => [c.case_id, c]),
);

function buildCleanImmunisations(dob, asof = PRACTICE_ASOF, overrides = {}) {
  return evaluateChildSchedule({ dob, records: [], asof }).map((d, idx) => {
    const ov = overrides[d.dose_code];
    if (ov) {
      return {
        imm_id: `imm_prac_${idx}`,
        dose_code: d.dose_code,
        vaccine: d.dose_code,
        due: d.due_date,
        ...ov,
      };
    }
    const given = d.due_date <= asof;
    return {
      imm_id: `imm_prac_${idx}`,
      dose_code: d.dose_code,
      vaccine: d.dose_code,
      due: d.due_date,
      given: given ? d.due_date : null,
      status: given ? "GIVEN" : "UPCOMING",
      source: given ? "CARD" : null,
    };
  });
}

export const PRACTICE_STEP_OPTIONS = [
  { id: "TYPO_REMEASURE", hi: "गलत लंबाई रोककर सही माप दोबारा लें", en: "Catch height typo & re-measure accurately" },
  { id: "REFER_NRC", hi: "तुरंत NRC रेफर करें व पर्ची बनाएँ", en: "Refer immediately to NRC & generate slip" },
  { id: "HOME_VISIT_NUTRITION", hi: "गृह भेंट करें और पोषण परामर्श दें", en: "Conduct home visit & nutrition counselling" },
  { id: "PLAY_SUNAIYE_AUDIO", hi: "सुनिए ऑडियो चलाकर माँ को ऊपरी आहार सिखाएँ", en: "Play Sunaiye complementary feeding audio" },
  { id: "REFER_ANM_VHND", hi: "ANM/VHND में छूटा टीका लगवाने भेजें (खुद न लगाएँ)", en: "Coordinate ANM/VHND for overdue dose" },
  { id: "CLOSE_ACTION_GREEN", hi: "सुधार पर कार्रवाई पूर्ण (RE_MEASURED) बंद करें", en: "Close action cleanly on weight improvement" },
  { id: "REFER_ANM_DANGER", hi: "खतरे का संकेत — आज ही ANM/PHC दिखाएँ", en: "Danger sign — refer to ANM/PHC today" },
];

export const ABHYAS_CASES = [
  {
    case_id: "ABHYAS_01_MEASURE",
    pillar_hi: "1. माप जाँच",
    pillar_en: "1. Measure",
    age_pillar: "9–12m",
    interactiveMode: "MEASURE_TYPO",
    child: {
      child_id: "chd_prac_01",
      ward_id: "ward_practice",
      name: "Meenu (Practice)",
      name_hi: "मीनू (अभ्यास)",
      sex: "F",
      dob: "2025-12-15",
      lbw: false,
      is_practice: true,
    },
    measurements: [
      { meas_id: "meas_prac_01a", child_id: "chd_prac_01", date: "2026-09-15", weight_kg: 7.4, len_ht_cm: 68.0, muac_cm: 13.2, oedema: false, z_wfh: -0.6 },
    ],
    immunisation: buildCleanImmunisations("2025-12-15"),
    asof: PRACTICE_ASOF,
    title_hi: "केस 1 (माप जाँच): घटती लंबाई की टाइपिंग गलती पकड़ें",
    title_en: "Case 1 (Measure): Catch Shrinking Height Typo (68 → 62 cm)",
    scenario_hi:
      "10 महीने की मीनू की पिछले माह लंबाई 68.0 सेमी दर्ज थी। आज नया माप भरते समय 62.0 सेमी और 7.8 किग्रा आ गया है। क्या 62.0 सेमी सही है या दोबारा मापकर सही लंबाई (69.0 सेमी) दर्ज करनी चाहिए?",
    scenario_en:
      "10-month-old Meenu measured 68.0 cm last month. Today 62.0 cm and 7.8 kg were typed. Catch the L0 shrinking-height warning and save a valid length (69.0 cm).",
    defaultInputs: { weight_kg: "7.8", len_ht_cm: "62.0" },
    correctedInputs: { weight_kg: 7.8, len_ht_cm: 69.0, muac_cm: 13.3 },
    expectedTier: "GREEN",
    expectedStep: "TYPO_REMEASURE",
    requireL0TypoCaught: true,
    hints_hi: [
      "संकेत 1: पहले 62.0 सेमी पर जाँच देखें — क्या बच्चे की लंबाई पिछले महीने (68.0 सेमी) से कम हो सकती है?",
      "संकेत 2: L0 चेतावनी कहती है लंबाई घट नहीं सकती। सही लंबाई 69.0 सेमी भरें और सही श्रेणी (सामान्य / GREEN) चुनें।",
      "उत्तर: लंबाई 69.0 सेमी (वजन 7.8 किग्रा) भरें, श्रेणी GREEN चुनें और 'गलत लंबाई रोककर सही माप दोबारा लें' पर टिक करें।",
    ],
    hints_en: [
      "Hint 1: Check 62.0 cm first — can a child's length shrink from last month's 68.0 cm?",
      "Hint 2: The L0 check flags shrinking height. Enter corrected length 69.0 cm and pick GREEN.",
      "Answer: Enter 69.0 cm (7.8 kg), choose GREEN, and select 'Catch height typo & re-measure accurately'.",
    ],
    feedback_hi: {
      pass: "शाबाश! आपने 68 → 62 सेमी टाइपिंग त्रुटि L0 चेतावनी से पकड़ी और सही माप (69.0 सेमी) पर मीनू का सामान्य (GREEN) स्तर पुष्ट किया।",
      fail: "माप की जाँच अधूरी है या श्रेणी सही नहीं है। पहले 62 सेमी की गलती परखें और फिर सही लंबाई (≥ 68 सेमी) व GREEN चुनें।",
    },
    feedback_en: {
      pass: "Great catch! You flagged the 68 → 62 cm typo with L0 guardian and scored the corrected 69.0 cm measurement as GREEN.",
      fail: "Not quite — verify the 62 cm L0 shrinking warning first, then enter valid height (>= 68 cm) and GREEN.",
    },
  },
  {
    case_id: "ABHYAS_02_MUAC_RED",
    pillar_hi: "2. श्रेणी (Tier)",
    pillar_en: "2. Tier",
    age_pillar: "6–12m",
    interactiveMode: "CLASSIFY",
    child: {
      child_id: "chd_prac_02",
      ward_id: "ward_practice",
      name: "Rani (Practice)",
      name_hi: "रानी (अभ्यास)",
      sex: "F",
      dob: "2025-12-15",
      lbw: false,
      is_practice: true,
    },
    measurements: [
      { meas_id: "meas_prac_02a", child_id: "chd_prac_02", date: "2026-10-15", weight_kg: 7.2, len_ht_cm: 70.0, muac_cm: 11.2, oedema: false },
    ],
    immunisation: buildCleanImmunisations("2025-12-15"),
    asof: PRACTICE_ASOF,
    title_hi: "केस 2 (श्रेणी): MUAC 11.2 सेमी (बिना सूजन)",
    title_en: "Case 2 (Tier): MUAC 11.2 cm without Oedema",
    scenario_hi:
      "10 महीने की रानी का वजन 7.2 किग्रा और लंबाई 70.0 सेमी है, लेकिन बांह की गोलाई (MUAC) 11.2 सेमी है (पैरों में सूजन नहीं है)। सही श्रेणी और कदम चुनें।",
    scenario_en:
      "10-month-old Rani weighs 7.2 kg (70.0 cm), has no oedema, but her MUAC is 11.2 cm. Pick her risk tier and action.",
    expectedTier: "RED",
    expectedActionCode: "ACT_6_24M_RED_SAM_MUAC",
    expectedStep: "REFER_NRC",
    hints_hi: [
      "संकेत 1: वजन देखकर भ्रमित न हों — MUAC 11.5 सेमी से कम होने पर L1 सुरक्षा नियम लागू होता है।",
      "संकेत 2: MUAC < 11.5 सेमी गंभीर कुपोषण (SAM / RED) है — इसके लिए तुरंत NRC रेफरल जरूरी है।",
      "उत्तर: श्रेणी RED (तुरंत रेफर) और कदम 'तुरंत NRC रेफर करें व पर्ची बनाएँ' चुनें।",
    ],
    hints_en: [
      "Hint 1: Do not look at weight alone — MUAC below 11.5 cm triggers the L1 safety floor.",
      "Hint 2: MUAC 11.2 cm is SAM (RED) and mandates immediate NRC referral.",
      "Answer: Select RED and 'Refer immediately to NRC & generate slip'.",
    ],
    feedback_hi: {
      pass: "बिल्कुल सही! MUAC < 11.5 सेमी होने पर L1 नियम से बच्चा तुरंत RED (SAM) में आता है और NRC रेफर किया जाता है।",
      fail: "MUAC 11.2 सेमी (< 11.5 सेमी कटऑफ) की जांच दोबारा करें और सही RED श्रेणी व NRC कदम चुनें।",
    },
    feedback_en: {
      pass: "Spot on! MUAC below 11.5 cm sets the L1 floor to RED (SAM) requiring NRC referral.",
      fail: "Check the 11.5 cm MUAC cutoff again — pick RED and immediate NRC referral.",
    },
  },
  {
    case_id: "ABHYAS_03_FLATLINE",
    pillar_hi: "3. शुरुआती गिरावट",
    pillar_en: "3. Drift",
    age_pillar: "12–24m",
    interactiveMode: "CLASSIFY",
    child: {
      child_id: "chd_prac_03",
      ward_id: "ward_practice",
      name: "Kavya (Practice)",
      name_hi: JSON_CASE_BY_ID.ABHYAS_CASE_03_12_24M?.child?.name_hi || "काव्या (अभ्यास)",
      sex: "F",
      dob: "2025-03-15",
      lbw: false,
      is_practice: true,
    },
    measurements: [
      { meas_id: "meas_prac_03a", child_id: "chd_prac_03", date: "2026-09-15", weight_kg: 8.6, len_ht_cm: 76.5, muac_cm: 13.0, z_wfh: -0.5 },
      { meas_id: "meas_prac_03b", child_id: "chd_prac_03", date: "2026-10-15", weight_kg: 8.6, len_ht_cm: 77.5, muac_cm: 12.2, z_wfh: -0.8 },
    ],
    immunisation: buildCleanImmunisations("2025-03-15"),
    asof: PRACTICE_ASOF,
    title_hi: JSON_CASE_BY_ID.ABHYAS_CASE_03_12_24M?.title_hi || "केस 3 (गिरावट): लगातार 2 माह वजन ठहराव",
    title_en: "Case 3 (Drift): 2-Month Weight Flatline despite Normal WHZ",
    scenario_hi:
      JSON_CASE_BY_ID.ABHYAS_CASE_03_12_24M?.scenario_hi ||
      "19 महीने की काव्या का वजन पिछले महीने भी 8.6 किग्रा था और इस महीने भी 8.6 किग्रा ही है (MUAC 12.2 सेमी, WHZ -0.8)। सही श्रेणी व कदम चुनें।",
    scenario_en:
      "19-month-old Kavya weighed 8.6 kg last month and is still 8.6 kg this month (WHZ -0.8, MUAC 12.2 cm). Identify the early-drift tier.",
    expectedTier: "YELLOW",
    expectedStep: "HOME_VISIT_NUTRITION",
    hints_hi: [
      "संकेत 1: WHZ सामान्य (-0.8) है, पर वजन लगातार 2 माह से 8.6 किग्रा पर रुका (Flatline) है।",
      "संकेत 2: L2 Flatline नियम हरी (GREEN) श्रेणी को ऊपर उठाकर पीली (YELLOW) कर देता है।",
      "उत्तर: YELLOW श्रेणी और 'गृह भेंट करें और पोषण परामर्श दें' चुनें।",
    ],
    hints_en: [
      "Hint 1: WHZ looks normal (-0.8), yet weight has not gained across 2 weighings (8.6 → 8.6 kg).",
      "Hint 2: The L2 FLATLINE rule escalates GREEN to YELLOW for early home intervention.",
      "Answer: Choose YELLOW and 'Conduct home visit & nutrition counselling'.",
    ],
    feedback_hi: {
      pass:
        JSON_CASE_BY_ID.ABHYAS_CASE_03_12_24M?.teaching_point_hi ||
        "सही निर्णय! वजन ठहराव (Flatline) शुरुआती संकेत है — सामान्य WHZ के बावजूद काव्या YELLOW श्रेणी में आती है।",
      fail: "वजन 8.6 → 8.6 किग्रा (0 ग्राम बढ़त) पर ध्यान दें — L2 नियम इसे YELLOW श्रेणी में लाता है।",
    },
    feedback_en: {
      pass: "Correct! A 2-month weight flatline triggers L2 YELLOW watch even before WHZ drops below -2 SD.",
      fail: "Check the zero weight gain (8.6 → 8.6 kg) — L2 raises Kavya to YELLOW for a home visit.",
    },
  },
  {
    case_id: "ABHYAS_04_COUNSELLING",
    pillar_hi: "4. परामर्श (सुनिए)",
    pillar_en: "4. Counselling",
    age_pillar: "7m",
    interactiveMode: "SUNAIYE",
    child: {
      child_id: "chd_prac_04",
      ward_id: "ward_practice",
      name: "Gudiya / Mira (Practice)",
      name_hi: "मीरा · 7 माह (अभ्यास)",
      sex: "F",
      dob: "2026-03-15",
      lbw: true,
      is_practice: true,
    },
    measurements: [
      { meas_id: "meas_prac_04a", child_id: "chd_prac_04", date: "2026-10-15", weight_kg: 6.4, len_ht_cm: 66.0, muac_cm: 12.6, oedema: false, z_wfh: -1.2 },
    ],
    immunisation: buildCleanImmunisations("2026-03-15"),
    asof: PRACTICE_ASOF,
    title_hi: "केस 4 (परामर्श): 7 माह के बच्चे को अभी भी केवल माँ का दूध",
    title_en: "Case 4 (Counselling): 7-Month-Old on Exclusive Breastmilk Only",
    scenario_hi:
      "7 महीने की मीरा (वजन 6.4 किग्रा, WHZ -1.2) को माँ अभी भी केवल अपना दूध दे रही हैं और गाढ़ा ऊपरी आहार शुरू नहीं किया है। सही 'सुनिए' ऑडियो स्क्रिप्ट चुनकर चलाएँ और निर्णय लें।",
    scenario_en:
      "7-month-old Mira (6.4 kg, WHZ -1.2) is still fed breastmilk only without thick complementary food. Pick and play the matching Sunaiye script.",
    expectedTier: "GREEN",
    expectedActionCode: "ACT_6_24M_GREEN_ROUTINE_FOLLOWUP",
    expectedScriptId: "SUN_02_COMP_FEED_6_8M",
    expectedStep: "PLAY_SUNAIYE_AUDIO",
    hints_hi: [
      "संकेत 1: बच्चा 6 माह से ऊपर (7 माह) है और उसे घर का गाढ़ा ऊपरी आहार तुरंत शुरू करना है।",
      "संकेत 2: WHZ सामान्य (-1.2, कोई MUAC/टीका कमी नहीं -> GREEN) है, और सही स्क्रिप्ट '6 माह पर ऊपरी आहार की शुरुआत (SUN_02)' है।",
      "उत्तर: स्क्रिप्ट 'SUN_02_COMP_FEED_6_8M' चुनकर ▶ सुनें बटन दबाएँ, श्रेणी GREEN और 'सुनिए ऑडियो चलाकर माँ को ऊपरी आहार सिखाएँ' चुनें।",
    ],
    hints_en: [
      "Hint 1: The infant is past 6 months (7m) and must start thick semi-solid home foods.",
      "Hint 2: Measurements are in GREEN range, and the matching script is 'Starting Complementary Foods (SUN_02)'.",
      "Answer: Select SUN_02_COMP_FEED_6_8M, tap Play Audio, pick GREEN, and choose 'Play Sunaiye complementary feeding audio'.",
    ],
    feedback_hi: {
      pass: "उत्कृष्ट! 6 माह पूरे होने पर मोटा/गाढ़ा ऊपरी आहार (1/2 चम्मच घी/तेल सहित) शुरू कराना और स्तनपान जारी रखना आवश्यक है।",
      fail: "सुनिश्चित करें कि आपने 6+ माह के ऊपरी आहार वाली सही 'सुनिए' स्क्रिप्ट चलायी है और सही श्रेणी/कदम चुना है।",
    },
    feedback_en: {
      pass: "Well done! Playing SUN_02 teaches mothers to begin thick calorie-dense foods at 6 months alongside breastmilk.",
      fail: "Make sure you select and play the 6-8m complementary feeding script (SUN_02) and choose GREEN.",
    },
  },
  {
    case_id: "ABHYAS_05_VACCINE",
    pillar_hi: "5. टीकाकरण",
    pillar_en: "5. Vaccine",
    age_pillar: "6–12m",
    interactiveMode: "CLASSIFY",
    child: {
      child_id: "chd_prac_05",
      ward_id: "ward_practice",
      name: "Ansh (Practice)",
      name_hi: JSON_CASE_BY_ID.ABHYAS_CASE_02_6_12M?.child?.name_hi || "अंश (अभ्यास)",
      sex: "M",
      dob: "2026-02-15",
      lbw: false,
      is_practice: true,
    },
    measurements: [
      { meas_id: "meas_prac_05a", child_id: "chd_prac_05", date: "2026-10-15", weight_kg: 8.2, len_ht_cm: 70.0, muac_cm: 13.5, oedema: false, z_wfh: 0.1 },
    ],
    immunisation: buildCleanImmunisations("2026-02-15", PRACTICE_ASOF, {
      "PENTA-3": { given: null, status: "DUE", source: null },
      "OPV-3": { given: null, status: "DUE", source: null },
    }),
    asof: PRACTICE_ASOF,
    title_hi: "केस 5 (टीकाकरण): छूटे हुए पेंटा-3 और ओपीवी-3 टीके",
    title_en: "Case 5 (Vaccine): Overdue Penta-3 & OPV-3 Dose",
    scenario_hi:
      "8 महीने के अंश का वजन सामान्य (8.2 किग्रा) है, लेकिन 14 सप्ताह का पेंटा-3 और ओपीवी-3 टीका अभी तक नहीं लगा है। सही श्रेणी और आपकी भूमिका क्या होगी?",
    scenario_en:
      "8-month-old Ansh has normal weight (8.2 kg), but his 14-week Penta-3 and OPV-3 doses are overdue. Choose the right tier and AWW action.",
    expectedTier: "YELLOW",
    expectedActionCode: "ACT_6_24M_YELLOW_MISSED_VACCINE",
    expectedStep: "REFER_ANM_VHND",
    hints_hi: [
      "संकेत 1: बकाया टीका (ग्रेस अवधि के बाद) L2 में 'MISSED_VACCINE' संकेत जोड़कर श्रेणी YELLOW करता है।",
      "संकेत 2: AWW खुद टीका नहीं लगाती — परिवार को ANM/आशा के अगले VHND सत्र में भेजती है।",
      "उत्तर: YELLOW श्रेणी और 'ANM/VHND में छूटा टीका लगवाने भेजें' चुनें।",
    ],
    hints_en: [
      "Hint 1: An overdue UIP vaccine triggers L2 MISSED_VACCINE (escalates GREEN to YELLOW).",
      "Hint 2: AWW coordinates with ANM/VHND rather than administering injections directly.",
      "Answer: Pick YELLOW and 'Coordinate ANM/VHND for overdue dose'.",
    ],
    feedback_hi: {
      pass: "सही! छूटा टीका बच्चे को संक्रमण व वजन गिरावट के जोखिम में डालता है — AWW की भूमिका परिवार को ANM/VHND से जोड़ना है।",
      fail: "ध्यान दें: छूटे टीके से बच्चा YELLOW होता है और कार्य 'ANM/VHND समन्वय' होता है।",
    },
    feedback_en: {
      pass: "Correct! Missed doses raise risk to YELLOW, and the AWW action is ANM/VHND coordination.",
      fail: "Re-check: an overdue vaccine makes the child YELLOW and requires ANM/VHND coordination.",
    },
  },
  {
    case_id: "ABHYAS_06_CLOSURE",
    pillar_hi: "6. कार्रवाई पूर्ण",
    pillar_en: "6. Closure",
    age_pillar: "12–24m",
    interactiveMode: "CLOSURE_REMEASURE",
    child: {
      child_id: "chd_prac_06",
      ward_id: "ward_practice",
      name: "Aarav Practice",
      name_hi: "आरव (अभ्यास — सुधार)",
      sex: "M",
      dob: "2025-06-15",
      lbw: false,
      is_practice: true,
    },
    measurements: [
      { meas_id: "meas_prac_06a", child_id: "chd_prac_06", date: "2026-09-15", weight_kg: 8.0, len_ht_cm: 77.5, muac_cm: 12.8, oedema: false, z_wfh: -2.1 },
    ],
    actions: [
      { action_id: "act_prac_06", child_id: "chd_prac_06", trigger: "MAM_WHZ", tier: "YELLOW", action_code: "ACT_6_24M_YELLOW_MAM_WHZ", status: "DONE", created: "2026-09-16T09:00:00Z" },
    ],
    immunisation: buildCleanImmunisations("2025-06-15"),
    asof: PRACTICE_ASOF,
    title_hi: "केस 6 (फॉलो-अप क्लोज़र): दोबारा माप में वजन सुधार",
    title_en: "Case 6 (Closure): Re-measure Improves Weight (YELLOW → GREEN)",
    scenario_hi:
      "पिछले महीने आरव पीली (YELLOW, 8.0 किग्रा, WHZ -2.1) श्रेणी में था और गृह भेंट कार्य 'पूर्ण (DONE)' चिह्नित है। आज दोबारा माप में वजन बढ़कर 9.2 किग्रा और लंबाई 78.0 सेमी (WHZ -0.9) हो गई है। दोबारा माप दर्ज कर कार्रवाई बंद करें।",
    scenario_en:
      "Last month Aarav was YELLOW (8.0 kg, WHZ -2.1) with home-visit action DONE waiting for re-measurement. Today he weighs 9.2 kg (78.0 cm, WHZ -0.9). Re-score and close the action.",
    defaultInputs: { weight_kg: "9.2", len_ht_cm: "78.0" },
    expectedTier: "GREEN",
    expectedActionCode: "ACT_6_24M_GREEN_ROUTINE_FOLLOWUP",
    expectedStep: "CLOSE_ACTION_GREEN",
    hints_hi: [
      "संकेत 1: जब तक नया माप नहीं भरा जाता, 'DONE' कार्रवाई पूरी तरह बंद (RE_MEASURED) नहीं होती।",
      "संकेत 2: 9.2 किग्रा और 78.0 सेमी पर नया WHZ सामान्य (> -2 SD) हो जाता है -> GREEN!",
      "उत्तर: वजन 9.2 व लंबाई 78.0 रखकर GREEN और 'सुधार पर कार्रवाई पूर्ण (RE_MEASURED) बंद करें' चुनें।",
    ],
    hints_en: [
      "Hint 1: A DONE action remains pending until a follow-up measurement closes it (RE_MEASURED).",
      "Hint 2: At 9.2 kg / 78.0 cm his WFH z-score returns to normal -> GREEN.",
      "Answer: Keep 9.2 kg / 78.0 cm, choose GREEN, and 'Close action cleanly on weight improvement'.",
    ],
    feedback_hi: {
      pass: "शाबाश! दोबारा माप में सुधार दर्ज होते ही कार्रवाई RE_MEASURED के रूप में बंद होती है और बच्चा GREEN हो जाता है।",
      fail: "सुधार के बाद की नई श्रेणी (GREEN) और कार्रवाई क्लोज़र कदम की पुनः जांच करें।",
    },
    feedback_en: {
      pass: "Awesome! Follow-up re-measurement closes the loop cleanly to RE_MEASURED and moves the child back to GREEN.",
      fail: "Check the improved follow-up tier (GREEN) and select the closure action step.",
    },
  },
  {
    case_id: "ABHYAS_07_OEDEMA",
    pillar_hi: "7. रेफरल (सूजन)",
    pillar_en: "7. Referral",
    age_pillar: "18–24m",
    interactiveMode: "CLASSIFY",
    child: {
      child_id: "chd_prac_07",
      ward_id: "ward_practice",
      name: "Munna (Practice)",
      name_hi: "मुन्ना (अभ्यास)",
      sex: "M",
      dob: "2024-12-15",
      lbw: false,
      is_practice: true,
    },
    measurements: [
      { meas_id: "meas_prac_07a", child_id: "chd_prac_07", date: "2026-10-15", weight_kg: 10.5, len_ht_cm: 82.0, muac_cm: 13.6, oedema: true, z_wfh: -0.4 },
    ],
    immunisation: buildCleanImmunisations("2024-12-15"),
    asof: PRACTICE_ASOF,
    title_hi: "केस 7 (रेफरल): दोनों पैरों में सूजन (Oedema) के साथ SAM",
    title_en: "Case 7 (Referral): SAM with Bilateral Oedema despite Normal Weight",
    scenario_hi:
      "22 महीने के मुन्ना का वजन 10.5 किग्रा (WHZ -0.4) और MUAC 13.6 सेमी दिख रहा है, लेकिन दोनों पैरों के ऊपर अंगूठे से दबाने पर गड्ढा (पिटिंग ओडीमा) बनता है। सही निर्णय लें।",
    scenario_en:
      "22-month-old Munna shows 10.5 kg (WHZ -0.4) and MUAC 13.6 cm, yet has bilateral pitting pedal oedema. What is his risk tier and next step?",
    expectedTier: "RED",
    expectedActionCode: "ACT_6_24M_RED_SAM_OEDEMA",
    expectedStep: "REFER_NRC",
    hints_hi: [
      "संकेत 1: सूजन (पानी भरने) के कारण वजन ज्यादा दिख सकता है — दोनों पैरों में पिटिंग ओडीमा अपने आप SAM है।",
      "संकेत 2: L1 नियम में ओडीमा मिलने पर बिना देरी श्रेणी RED और NRC रेफरल पर्ची बनती है।",
      "उत्तर: RED चुनें और 'तुरंत NRC रेफर करें व पर्ची बनाएँ' पर क्लिक करें।",
    ],
    hints_en: [
      "Hint 1: Fluid retention masks weight loss — bilateral pitting oedema alone defines SAM.",
      "Hint 2: Oedema immediately sets L1 floor to RED and mandates an NRC referral slip.",
      "Answer: Select RED and 'Refer immediately to NRC & generate slip'.",
    ],
    feedback_hi: {
      pass: "सटीक! दोनों पैरों में पिटिंग ओडीमा होने पर वजन या MUAC सामान्य दिखने पर भी बच्चा गंभीर (RED) श्रेणी में आता है।",
      fail: "याद रखें: पिटिंग ओडीमा मिलने पर कोई भी वजन हो, बच्चा RED (SAM) और NRC रेफरल में आता है।",
    },
    feedback_en: {
      pass: "Exact! Bilateral oedema overrides weight and MUAC under L1, classifying as RED with NRC referral.",
      fail: "Remember: oedema unconditionally sets L1 to RED and requires NRC referral.",
    },
  },
  {
    case_id: "ABHYAS_08_LETHARGY",
    pillar_hi: "8. सुस्त संकेत",
    pillar_en: "8. Lethargy",
    age_pillar: "36–72m",
    interactiveMode: "CLASSIFY",
    child: {
      child_id: "chd_prac_08",
      ward_id: "ward_practice",
      name: "Deepak (Practice)",
      name_hi: JSON_CASE_BY_ID.ABHYAS_CASE_04_36_72M?.child?.name_hi || "दीपक (अभ्यास)",
      sex: "M",
      dob: "2022-10-15",
      lbw: false,
      is_practice: true,
    },
    measurements: [
      { meas_id: "meas_prac_08a", child_id: "chd_prac_08", date: "2026-10-15", weight_kg: 13.8, len_ht_cm: 98.0, muac_cm: 13.4, oedema: false, z_wfh: -0.6 },
    ],
    attendance: [{ attendance_id: "att_prac_08", child_id: "chd_prac_08", date: PRACTICE_ASOF, present: true, lethargic: true }],
    illness: [{ ill_id: "ill_prac_08", child_id: "chd_prac_08", start: "2026-10-14", type: "FEVER" }],
    immunisation: buildCleanImmunisations("2022-10-15"),
    asof: PRACTICE_ASOF,
    title_hi: "केस 8 (ऊर्जा जांच): केंद्र में आज सुस्त बच्चा + बुखार",
    title_en: "Case 8 (Lethargy): Inactive Child Today + Fever (Danger Sign)",
    scenario_hi:
      "4 साल का दीपक आज उपस्थिति में बिल्कुल सुस्त (खेल नहीं रहा) दिख रहा है और कल से बुखार भी है। उसका वजन सामान्य (13.8 किग्रा, WHZ -0.6) है। F12 ऊर्जा-जांच नियम के अनुसार श्रेणी व कदम चुनें।",
    scenario_en:
      "4-year-old Deepak is marked Lethargic (😴 सुस्त) today with fever since yesterday, though weight is normal (13.8 kg). Choose his F12 Danger-Sign tier and step.",
    expectedTier: "YELLOW",
    expectedTrigger: "DANGER_SIGN",
    expectedStep: "REFER_ANM_DANGER",
    hints_hi: [
      "संकेत 1: सुस्त + बुखार होने से F12 का L2 'DANGER_SIGN' नियम सक्रिय होता है।",
      "संकेत 2: DANGER_SIGN मूल श्रेणी (GREEN) को ठीक एक स्तर ऊपर (YELLOW) बढ़ाता है और आज ही ANM/PHC जाँच बताता है।",
      "उत्तर: YELLOW चुनें और 'खतरे का संकेत — आज ही ANM/PHC दिखाएँ' पर क्लिक करें।",
    ],
    hints_en: [
      "Hint 1: Lethargy combined with recent fever activates F12 L2 DANGER_SIGN.",
      "Hint 2: DANGER_SIGN raises the tier by one level (GREEN → YELLOW) for same-day ANM/PHC check.",
      "Answer: Pick YELLOW and 'Danger sign — refer to ANM/PHC today'.",
    ],
    feedback_hi: {
      pass: "सही निर्णय! सुस्ती + बुखार होने पर खतरे का संकेत (DANGER_SIGN) श्रेणी को 1 स्तर बढ़ाकर आज ही ANM/PHC रेफर करता है।",
      fail: "F12 ऊर्जा नियम दोबारा जांचें: सुस्त + बीमारी होने पर GREEN से 1 स्तर बढ़कर YELLOW और आज ही ANM/PHC दिखाना सही कदम है।",
    },
    feedback_en: {
      pass: "Right call! Lethargy + fever raises the tier by one level via DANGER_SIGN to same-day ANM/PHC care.",
      fail: "Check F12 again: lethargy + illness triggers +1 level (YELLOW) and same-day ANM/PHC referral.",
    },
  },
];

export function buildPracticeSeedRows() {
  const children = [];
  const measurements = [];
  const actions = [];
  for (const c of ABHYAS_CASES) {
    children.push({ ...c.child, is_practice: true });
    for (const m of c.measurements || []) {
      measurements.push({ ...m, is_practice: true });
    }
    for (const a of c.actions || []) {
      actions.push({ ...a, is_practice: true });
    }
  }
  return { children, measurements, actions };
}

/**
 * Seed isolated `practice_*` Dexie stores only — never writes to real ward stores or `sync_queue`.
 */
export async function seedPracticeSandbox({ storage = db, forceReset = false } = {}) {
  const { children, measurements, actions } = buildPracticeSeedRows();
  const existingChildren = await storage.practice_children.count();
  if (forceReset || existingChildren === 0) {
    await storage.practice_children.clear();
    await storage.practice_measurements.clear();
    await storage.practice_actions.clear();
    if (children.length > 0) await storage.practice_children.bulkPut(children);
    if (measurements.length > 0) await storage.practice_measurements.bulkPut(measurements);
    if (actions.length > 0) await storage.practice_actions.bulkPut(actions);
    if (forceReset) {
      await storage.practice_progress.clear();
    }
  }
  const progressRows = await storage.practice_progress.toArray();
  return Object.fromEntries(progressRows.map((p) => [p.case_id, p]));
}

/**
 * Evaluate a practice case using the REAL riskEngine + L0 plausibility checks (`scoreChild`).
 * Pure & deterministic — zero LLM calls, zero side effects.
 */
export function runAbhyasCase(caseDef, answers = {}, { attempt = 1 } = {}) {
  if (!caseDef) {
    return { passed: false, actualRisk: null, l0Check: null, feedback: "", hint: "" };
  }

  let effectiveMeas = [...(caseDef.measurements || [])];
  let l0Check = null;
  let typoWasTested = !caseDef.requireL0TypoCaught;

  if (caseDef.interactiveMode === "MEASURE_TYPO" || caseDef.interactiveMode === "CLOSURE_REMEASURE") {
    const prevMeas = effectiveMeas[effectiveMeas.length - 1] || null;
    const hasWt = Object.prototype.hasOwnProperty.call(answers, "weight_kg");
    const hasHt = Object.prototype.hasOwnProperty.call(answers, "len_ht_cm");
    const wt = hasWt ? Number(answers.weight_kg) : Number(caseDef.defaultInputs?.weight_kg ?? prevMeas?.weight_kg);
    const ht = hasHt ? Number(answers.len_ht_cm) : Number(caseDef.defaultInputs?.len_ht_cm ?? prevMeas?.len_ht_cm);
    const muac = prevMeas?.muac_cm ?? 13.0;
    const ageDays = ageDaysFromDob(caseDef.child.dob, caseDef.asof);
    const ageMonths = ageMonthsFromDob(caseDef.child.dob, caseDef.asof);
    l0Check = validateMeasurementPlausibility(
      { weight_kg: wt, len_ht_cm: ht, muac_cm: muac },
      prevMeas,
      ageMonths,
      answers.lang || "hi",
    );
    if (caseDef.requireL0TypoCaught) {
      typoWasTested = Boolean(answers.typoCaught || l0Check.warnings.length > 0);
    }
    if (l0Check.errors.length === 0 && l0Check.warnings.length === 0) {
      const zWfh = estimateApproxWfhZ(wt, ht, prevMeas, {
        sex: caseDef.child.sex,
        ageDays,
        measType: ageDays < 731 ? "LENGTH" : "HEIGHT",
      });
      effectiveMeas.push({
        meas_id: `meas_${caseDef.case_id}_new`,
        child_id: caseDef.child.child_id,
        date: caseDef.asof,
        weight_kg: wt,
        len_ht_cm: ht,
        muac_cm: caseDef.case_id === "ABHYAS_06_CLOSURE" ? 13.4 : muac,
        oedema: false,
        z_wfh: zWfh,
      });
    }
  }

  const actualRisk = evaluateChildRisk({
    child: caseDef.child,
    measurements: effectiveMeas,
    attendance: caseDef.attendance || [],
    thr: caseDef.thr || [],
    illness: caseDef.illness || [],
    immunisation: caseDef.immunisation || [],
    asof: caseDef.asof || PRACTICE_ASOF,
  });

  const expectedTier = caseDef.expectedTier || actualRisk.tier;
  const tierMatches = actualRisk.tier === expectedTier && answers.tier === expectedTier;
  const stepMatches = answers.step === caseDef.expectedStep;
  const triggerMatches = caseDef.expectedTrigger ? actualRisk.trigger === caseDef.expectedTrigger : true;
  const actionMatches = caseDef.expectedActionCode
    ? actualRisk.action?.action_code === caseDef.expectedActionCode
    : true;
  const scriptMatches = caseDef.expectedScriptId
    ? answers.scriptId === caseDef.expectedScriptId && Boolean(answers.audioPlayed)
    : true;
  const noL0Blocker = !l0Check || (l0Check.errors.length === 0 && l0Check.warnings.length === 0);

  const passed = Boolean(
    tierMatches && stepMatches && triggerMatches && actionMatches && scriptMatches && typoWasTested && noL0Blocker,
  );

  const hints = answers.lang === "en" ? caseDef.hints_en : caseDef.hints_hi;
  const hintIdx = Math.max(0, Math.min((hints?.length || 1) - 1, Number(attempt) - 1));
  const hint = !passed && hints?.length ? hints[hintIdx] : "";
  const fb = answers.lang === "en" ? caseDef.feedback_en : caseDef.feedback_hi;

  return {
    passed,
    actualRisk,
    l0Check,
    feedback: passed ? fb.pass : fb.fail,
    hint,
    expectedTier,
    expectedStep: caseDef.expectedStep,
    expectedActionCode: caseDef.expectedActionCode || actualRisk.action?.action_code || null,
  };
}

/**
 * Persist practice attempt in `practice_*` Dexie stores and emit ONLY a lightweight `practice_case` event.
 * Never touches real ward `children`, `measurements`, `actions`, or operational outbox tables.
 */
export async function submitAbhyasCaseAttempt({
  caseId,
  answers = {},
  session = null,
  attempt = 1,
  storage = db,
} = {}) {
  const caseDef = ABHYAS_CASES.find((c) => c.case_id === caseId);
  if (!caseDef) return { passed: false, feedback: "Unknown case" };

  const res = runAbhyasCase(caseDef, answers, { attempt });
  const nowIso = new Date().toISOString();
  const userId = resolveUserId(session);

  if (caseDef.interactiveMode === "CLOSURE_REMEASURE" && res.passed && storage.practice_actions) {
    await storage.practice_actions.put({
      action_id: `act_prac_06`,
      child_id: caseDef.child.child_id,
      status: "RE_MEASURED",
      resolved_at: nowIso,
    });
  }

  await storage.practice_progress.put({
    case_id: caseId,
    passed: res.passed,
    attempt_count: attempt,
    answers,
    actual_tier: res.actualRisk?.tier || null,
    updated_at: nowIso,
  });

  if (res.passed) {
    const progRows = await storage.practice_progress.toArray();
    const passedCount = progRows.filter((p) => p.passed).length;

    if (storage.training_progress) {
      await storage.training_progress.put({
        training_id: `trn_prac_${userId}_${caseId}`,
        user_id: userId,
        ward_id: session?.wardId || "ward_3",
        module: caseId,
        attempt,
        status: "PASSED",
        score_pct: 100,
        completed_at: nowIso,
      });
    }

    if (passedCount >= ABHYAS_CASES.length && storage.users) {
      const u = await storage.users.get(userId);
      if (u) {
        await storage.users.put({
          ...u,
          abhyas_completed: true,
          training_status: "COMPLETED",
        });
      }
    }

    if (storage.sync_queue) {
      const meta = buildSyncMeta({ updated_at: nowIso });
      await storage.sync_queue.put({
        queue_id: createId(ID_PREFIXES.sync_queue),
        table: "practice_case",
        record_id: caseId,
        operation: "EVENT",
        status: "PENDING",
        created_at: nowIso,
        ...meta,
        payload: {
          case_id: caseId,
          passed: true,
          user_id: userId,
          completed_at: nowIso,
        },
      });
    }
  }

  return res;
}
