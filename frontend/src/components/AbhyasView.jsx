import { useState } from "react";
import { BookOpen, CheckCircle2, Volume2 } from "lucide-react";
import abhyasData from "../../../content/abhyas_cases.json";
import sunaiyeScripts from "../../../content/sunaiye_scripts.json";
import { useLang } from "../lib/i18n.js";
import MeraPrabhaavCard from "./MeraPrabhaavCard.jsx";

export default function AbhyasView({ evaluatedChildren = [], detailsMap = {} }) {
  const { tr } = useLang();
  const cases = abhyasData?.practice_cases || [];
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [chosenTier, setChosenTier] = useState(null);
  const [speakingId, setSpeakingId] = useState(null);

  const activeCase = cases[selectedIdx] || null;
  const isCorrect = activeCase && chosenTier === activeCase.expected_tier;

  function speakHindi(scriptId, text) {
    if (!("speechSynthesis" in window)) return;
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(text);
    utter.lang = "hi-IN";
    utter.rate = 0.92;
    utter.onend = () => setSpeakingId(null);
    utter.onerror = () => setSpeakingId(null);
    setSpeakingId(scriptId);
    window.speechSynthesis.speak(utter);
  }

  return (
    <section className="stack" style={{ paddingBottom: "84px" }} aria-labelledby="abhyas-title">
      <MeraPrabhaavCard evaluatedChildren={evaluatedChildren} detailsMap={detailsMap} />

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
          <strong>{tr(activeCase.title_hi, activeCase.title_en || activeCase.title_hi)}</strong>
          <p>{tr(activeCase.scenario_hi, activeCase.scenario_en || activeCase.scenario_hi)}</p>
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
                  activeCase.teaching_point_en || activeCase.teaching_point_hi,
                )}
              </p>
            </div>
          )}
        </article>
      )}

      <div className="card stack">
        <h3>{tr("सुनाइए — परिवार परामर्श स्क्रिप्ट", "Sunaiye — Family Counselling Scripts")}</h3>
        <div className="timeline-list">
          {sunaiyeScripts.slice(0, 5).map((sc) => (
            <div key={sc.script_id} className="timeline-row stack">
              <div className="row-between">
                <strong>{tr(sc.title_hi, sc.title_en || sc.title_hi)}</strong>
                <button
                  type="button"
                  className="secondary-btn"
                  style={{ width: "auto", padding: "6px 10px", display: "inline-flex", alignItems: "center", gap: "4px" }}
                  onClick={() => speakHindi(sc.script_id, sc.script_hi)}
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
                {tr(sc.key_takeaway_hi, sc.key_takeaway_en || sc.key_takeaway_hi)}
              </p>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
