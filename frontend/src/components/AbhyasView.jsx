import { useState } from "react";
import { BookOpen, CheckCircle2, Volume2 } from "lucide-react";
import abhyasData from "../../../content/abhyas_cases.json";
import sunaiyeScripts from "../../../content/sunaiye_scripts.json";
import { useLang } from "../lib/i18n.js";
import MeraPrabhaavCard from "./MeraPrabhaavCard.jsx";

const CASE_EN = {
  ABHYAS_CASE_01_0_6M: {
    title_en: "Practice Case 1 (0–6m): Low Birth Weight Newborn",
    scenario_en:
      "Gudiya is a 2-month-old girl with a birth weight of 2.1 kg (LBW). Her mother shares that on her grandmother's advice she gives water and ghutti twice a day. Current weight is 3.4 kg and length is 53.0 cm.",
    teaching_point_en:
      "MUAC is not measured for infants under 6 months; advise exclusive breastfeeding and Kangaroo Mother Care for LBW infants.",
  },
  ABHYAS_CASE_02_6_12M: {
    title_en: "Practice Case 2 (6–12m): Delayed Complementary Feeding & Missed Vaccine",
    scenario_en:
      "Ansh is an 8-month-old boy. He is still receiving only breastmilk and thick home-cooked complementary food has not started yet. His 14-week Penta-3 and OPV-3 vaccines are also overdue.",
    teaching_point_en:
      "Thick complementary feeding must start right at 6 months, and overdue vaccines should be given at the next VHND session.",
  },
  ABHYAS_CASE_03_12_24M: {
    title_en: "Practice Case 3 (12–24m): 2-Month Weight Flatline",
    scenario_en:
      "19-month-old Kavya weighed 8.6 kg last month and is still 8.6 kg this month. Her MUAC is 12.2 cm. Standard static checks might show Green, but the weight flatline places her in Watch (YELLOW).",
    teaching_point_en:
      "Two consecutive months without weight gain and MUAC 12.2 cm are early warning signs — conduct a home visit and nutrition counselling immediately.",
  },
  ABHYAS_CASE_04_36_72M: {
    title_en: "Practice Case 4 (36–72m): 5 Days Absent from Centre & High Fever",
    scenario_en:
      "4-year-old Deepak has missed Hot Cooked Meals (HCM) at the Anganwadi centre for 5 consecutive days. A neighbour shared that he has had a fever since yesterday.",
    teaching_point_en:
      "Five consecutive days of missed Hot Cooked Meals (HCM) for a 3–6 year child automatically triggers a home-visit alert.",
  },
};

const SCRIPT_EN = {
  SUN_01_EBF_0_6M: {
    title_en: "First 6 Months: Breastmilk Only",
    key_takeaway_en: "Only breastmilk for the first 6 months — no water, ghutti, or animal milk.",
    script_en:
      "Namaste sister, your baby is under six months old. At this age, mother's milk is complete food and complete water. Even in summer, do not give extra water, ghutti, honey, or cow/buffalo milk. Outside water or bottles can cause stomach infections and diarrhoea, leading to weight loss. Breastfeed at least 8–10 times day and night whenever the baby asks.",
  },
  SUN_02_COMP_FEED_6_8M: {
    title_en: "At 6 Months: Starting Complementary Foods",
    key_takeaway_en: "Start thick complementary foods right at 6 months and add half a spoon of ghee/oil.",
    script_en:
      "Congratulations sister, your baby has completed six months. Breastmilk alone is no longer enough, so start thick home-cooked food today. Begin with 2–3 spoons of well-mashed dal, khichdi, porridge, or mashed banana. Ensure it is thick enough to drop slowly from a spoon, add half a spoon of ghee or oil for energy, and continue breastfeeding up to two years.",
  },
  SUN_03_DIARRHOEA_FEEDING: {
    title_en: "Feeding & ORS During and After Diarrhoea",
    key_takeaway_en: "Give ORS + 14 days Zinc during diarrhoea, continue milk and food, and add one extra meal during recovery.",
    script_en:
      "Sister, never stop feeding or breastfeeding when your child has diarrhoea. Give small sips of ORS with a clean spoon after every loose stool and complete the 14-day Zinc tablet course. Keep giving breastmilk and soft khichdi or curd-rice, and feed one extra bowl of thick food daily for two weeks after recovery.",
  },
  SUN_04_HANDWASH_WATER: {
    title_en: "Clean Hands & Safe Water Prevent Illness",
    key_takeaway_en: "Wash hands with soap before feeding and serve only covered, clean drinking water.",
    script_en:
      "Sister, even with good food, repeated diarrhoea or fever from unclean hands or unsafe water prevents weight gain. Always wash your hands with soap and clean water for 20 seconds before cooking, before feeding, and after cleaning the child. Keep drinking water covered in a clean vessel.",
  },
  SUN_05_NRC_COUNSELLING: {
    title_en: "NRC Admission: Essential Care for Recovery",
    key_takeaway_en: "NRC provides free treatment, therapeutic nutrition, and mother's stay & meals.",
    script_en:
      "Sister, do not worry — we are with you. Your child's weight and arm circumference are currently very low and home food alone cannot recover it quickly enough. At the government Nutrition Rehabilitation Centre (NRC), doctors and nurses provide 24-hour care, special therapeutic milk, free medicines, meals and stay for the mother, plus wage compensation.",
  },
  SUN_06_FLATLINE_RECOVERY: {
    title_en: "Acting on Weight Flatline: Small Changes, Big Impact",
    key_takeaway_en: "Feed THR only to the child, give thick meals 4–5 times daily, and re-weigh in 15 days.",
    script_en:
      "Sister, your child's weight has stayed flat for the last two months. It is not severe yet, so we can correct it at home now. Cook the Anganwadi Take-Home Ration (THR) separately just for this child, feed small thick meals 4–5 times a day with dal-rice, peanut or sattu halwa, and seasonal fruits, and re-weigh in 15 days.",
  },
  SUN_07_LBW_NEWBORN: {
    title_en: "Special Care for Low Birth Weight Newborns",
    key_takeaway_en: "Keep LBW babies warm with Kangaroo Mother Care and breastfeed every 2 hours.",
    script_en:
      "Sister, your newborn weighed under 2.5 kg at birth and needs extra warmth and feeding. Keep the baby skin-to-skin on your chest (Kangaroo Mother Care), breastfeed every 2 hours (waking gently if asleep), wipe with a clean cotton cloth instead of bathing for the first 7 days, and weigh monthly at the centre.",
  },
  SUN_08_PRESCHOOL_HCM_3_6Y: {
    title_en: "3–6 Years: Regular Meals & Learning at Centre",
    key_takeaway_en: "Send the child to the Anganwadi centre daily for Hot Cooked Meals and early learning.",
    script_en:
      "Sister, between 3 and 6 years the child's body and brain grow rapidly. Attending the Anganwadi centre daily provides fresh Hot Cooked Meals (HCM), morning snacks, and joyful early learning. Let us know if the child has been unwell at home, and please send them regularly starting tomorrow.",
  },
  SUN_09_VACCINE_TIMELY: {
    title_en: "Timely Immunisation: Shield Against Illness",
    key_takeaway_en: "Complete overdue vaccines at the next VHND session to protect against malnutrition and disease.",
    script_en:
      "Sister, timely vaccines protect children from measles, pneumonia, whooping cough, and encephalitis. Missed vaccines make children fall ill more often and lose weight. Please bring your immunisation card to the next VHND session; mild fever afterward is normal and shows protection is building.",
  },
};

export default function AbhyasView({
  evaluatedChildren = [],
  detailsMap = {},
  wardInfo = null,
  session = null,
  asof = "2026-10-15",
}) {
  const { lang, tr } = useLang();
  const cases = abhyasData?.practice_cases || [];
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [chosenTier, setChosenTier] = useState(null);
  const [speakingId, setSpeakingId] = useState(null);

  const activeCase = cases[selectedIdx] || null;
  const activeCaseEn = activeCase ? CASE_EN[activeCase.case_id] : null;
  const isCorrect = activeCase && chosenTier === activeCase.expected_tier;

  function speakText(scriptId, textHi, textEn) {
    if (!("speechSynthesis" in window)) return;
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(lang === "en" && textEn ? textEn : textHi);
    utter.lang = lang === "en" && textEn ? "en-IN" : "hi-IN";
    utter.rate = 0.92;
    utter.onend = () => setSpeakingId(null);
    utter.onerror = () => setSpeakingId(null);
    setSpeakingId(scriptId);
    window.speechSynthesis.speak(utter);
  }

  return (
    <section className="stack" style={{ paddingBottom: "84px" }} aria-labelledby="abhyas-title">
      <div
        className="warning-box row-between"
        style={{
          background: "#EFE3D6",
          border: "1px solid #DFCBB5",
          color: "#6E4726",
          padding: "10px 14px",
        }}
      >
        <strong style={{ fontSize: "13px", letterSpacing: "0.04em", textTransform: "uppercase" }}>
          {tr("अभ्यास मोड · Practice Sandbox", "Practice Mode · अभ्यास मोड")}
        </strong>
        <span className="muted" style={{ color: "#6E4726", fontWeight: 600 }}>
          {tr("वार्ड डेटा पर कोई असर नहीं", "Excluded from ward metrics")}
        </span>
      </div>

      <MeraPrabhaavCard
        evaluatedChildren={evaluatedChildren}
        detailsMap={detailsMap}
        wardInfo={wardInfo}
        session={session}
        asof={asof}
      />

      <div className="card stack">
        <h1 id="abhyas-title" className="page-title" style={{ display: "flex", alignItems: "center", gap: "8px" }}>
          <BookOpen size={22} aria-hidden="true" /> {tr("अभ्यास और सुनाइए", "Practice & Listen")}
        </h1>
        <p className="muted">
          {tr(
            "अभ्यास केसों में की गई प्रविष्टियाँ वार्ड के मुख्य आंकड़ों में नहीं जुड़तीं।",
            "Entries made in practice cases are excluded from ward analytics.",
          )}
        </p>

        {cases.length > 0 && (
          <div className="pill-row">
            {cases.map((c, idx) => (
              <button
                key={c.case_id}
                type="button"
                className={idx === selectedIdx ? "primary-btn" : "secondary-btn"}
                style={{ padding: "8px 12px", width: "auto" }}
                onClick={() => {
                  setSelectedIdx(idx);
                  setChosenTier(null);
                }}
              >
                {tr(`केस ${idx + 1}`, `Case ${idx + 1}`)} ({c.age_pillar})
              </button>
            ))}
          </div>
        )}
      </div>

      {activeCase && (
        <article className="hero-card">
          <strong>{tr(activeCase.title_hi, activeCaseEn?.title_en || activeCase.title_hi)}</strong>
          <p>{tr(activeCase.scenario_hi, activeCaseEn?.scenario_en || activeCase.scenario_hi)}</p>
          <div className="pill-row">
            {[
              { code: "GREEN", label: tr("सामान्य (हरा)", "Normal (Green)") },
              { code: "YELLOW", label: tr("ध्यान दें (पीला)", "Watch (Yellow)") },
              { code: "RED", label: tr("तुरंत रेफर (लाल)", "Urgent Refer (Red)") },
            ].map((opt) => (
              <button
                key={opt.code}
                type="button"
                className={chosenTier === opt.code ? "primary-btn" : "secondary-btn"}
                style={{ width: "auto", padding: "8px 14px" }}
                onClick={() => setChosenTier(opt.code)}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {chosenTier && (
            <div className="action-box">
              <strong style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                <CheckCircle2 size={16} aria-hidden="true" />
                {isCorrect
                  ? tr("सही निर्णय!", "Correct decision!")
                  : tr(`सुझावित स्तर: ${activeCase.expected_tier}`, `Expected tier: ${activeCase.expected_tier}`)}
              </strong>
              <p className="muted" style={{ marginTop: "6px", color: "var(--text-high-contrast)" }}>
                {tr(
                  activeCase.teaching_point_hi,
                  activeCaseEn?.teaching_point_en || activeCase.teaching_point_hi,
                )}
              </p>
            </div>
          )}
        </article>
      )}

      <div className="card stack">
        <h3>{tr("सुनाइए — परिवार परामर्श स्क्रिप्ट", "Sunaiye — Family Counselling Scripts")}</h3>
        <div className="timeline-list">
          {sunaiyeScripts.slice(0, 5).map((sc) => {
            const scEn = SCRIPT_EN[sc.script_id];
            return (
            <div key={sc.script_id} className="timeline-row stack">
              <div className="row-between">
                <strong>{tr(sc.title_hi, scEn?.title_en || sc.title_hi)}</strong>
                <button
                  type="button"
                  className="secondary-btn"
                  style={{ width: "auto", padding: "6px 10px", display: "inline-flex", alignItems: "center", gap: "4px" }}
                  onClick={() => speakText(sc.script_id, sc.script_hi, scEn?.script_en)}
                >
                  <Volume2 size={15} aria-hidden="true" />
                  <span>
                    {speakingId === sc.script_id
                      ? tr("बोल रहा है...", "Speaking...")
                      : tr("सुनें", "Listen")}
                  </span>
                </button>
              </div>
              <p className="muted" style={{ color: "var(--text-high-contrast)" }}>
                {tr(sc.key_takeaway_hi, scEn?.key_takeaway_en || sc.key_takeaway_hi)}
              </p>
            </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}
