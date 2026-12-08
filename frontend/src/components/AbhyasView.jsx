import { fetchPracticeRecommendations, getPracticeHint } from "../lib/abhyasCoach.js";
import { syncNow } from "../lib/syncClient.js";
import PracticeVoiceDrill from "./PracticeVoiceDrill.jsx";
import { useEffect, useRef, useState } from "react";
import { Award, BookOpen, CheckCircle2, HelpCircle, Play, RotateCcw, Square, Volume2 } from "lucide-react";
import sunaiyeScripts from "../../../content/sunaiye_scripts.json";
import {
  ABHYAS_CASES,
  PRACTICE_STEP_OPTIONS,
  runAbhyasCase,
  seedPracticeSandbox,
  submitAbhyasCaseAttempt,
} from "../lib/abhyas.js";
import { useLang } from "../lib/i18n.js";
import { createSpeechToggleController } from "../lib/speechToggle.js";
import MeraPrabhaavCard from "./MeraPrabhaavCard.jsx";

const SCRIPT_EN = {
  SUN_01_EBF_0_6M: {
    title_en: "First 6 Months: Exclusive Breastfeeding",
    key_takeaway_en: "Only breast milk for the first 6 months — no water, ghutti, or top milk at all.",
    script_en:
      "Namaste sister, your baby is under six months old. Only breast milk for the first 6 months — no water, ghutti, or top milk at all. Feed at least 8 to 10 times day and night.",
  },
  SUN_02_COMP_FEED_6_8M: {
    title_en: "Completing 6 Months: Starting Complementary Foods",
    key_takeaway_en:
      "Start thick mashed complementary foods as soon as 6 months are completed, adding half a spoon of ghee/oil.",
    script_en:
      "Congratulations sister, your baby has completed six months. Start thick mashed complementary foods as soon as 6 months are completed, adding half a spoon of ghee or oil, and continue breastfeeding.",
  },
  SUN_03_DIARRHOEA_FEEDING: {
    title_en: "Nutrition & ORS During and After Diarrhoea",
    key_takeaway_en:
      "Give ORS + Zinc for 14 days during diarrhoea, do not stop milk or food, and feed one extra meal daily during recovery.",
    script_en:
      "Sister, give ORS + Zinc for 14 days during diarrhoea, do not stop milk or food, and feed one extra meal daily for two weeks during recovery.",
  },
  SUN_04_HANDWASH_WATER: {
    title_en: "Preventing Illness with Clean Hands & Safe Water",
    key_takeaway_en:
      "Wash hands with soap before feeding the child and give only covered, clean drinking water.",
    script_en:
      "Sister, wash hands with soap before feeding the child and before cooking, and give only covered, clean drinking water to prevent infections.",
  },
  SUN_05_NRC_COUNSELLING: {
    title_en: "NRC Admission: Essential for Child's Life & Health",
    key_takeaway_en:
      "NRC provides free medical treatment, specialized therapeutic nutrition, and full boarding/food support for the mother.",
    script_en:
      "Sister, do not worry — NRC provides free medical treatment, specialized therapeutic nutrition, and full boarding and food support for the mother along with wage compensation.",
  },
};

export default function AbhyasView({
  evaluatedChildren = [],
  detailsMap = {},
  wardInfo = null,
  session = null,
  asof = "2026-10-15",
  readOnly = false,
}) {
  const { lang, tr } = useLang();
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [recommended, setRecommended] = useState([]);
  const [coachHint, setCoachHint] = useState(null);
  const [progressMap, setProgressMap] = useState({});
  const [chosenTier, setChosenTier] = useState("");
  const [chosenStep, setChosenStep] = useState("");
  const [weightInput, setWeightInput] = useState("");
  const [lenInput, setLenInput] = useState("");
  const [typoCaught, setTypoCaught] = useState(false);
  const [selectedScriptId, setSelectedScriptId] = useState("");
  const [audioPlayed, setAudioPlayed] = useState(false);
  const [attemptsByCase, setAttemptsByCase] = useState({});
  const [hintLevelByCase, setHintLevelByCase] = useState({});
  const [evalResult, setEvalResult] = useState(null);
  const [speakingId, setSpeakingId] = useState(null);
  const speechControllerRef = useRef(null);
  if (!speechControllerRef.current) {
    speechControllerRef.current = createSpeechToggleController({
      onStateChange: (nextId) => setSpeakingId(nextId),
    });
  }

  useEffect(() => {
    return () => {
      speechControllerRef.current?.stop();
    };
  }, []);
  const [resetting, setResetting] = useState(false);

  const activeCase = ABHYAS_CASES[selectedIdx] || ABHYAS_CASES[0];
  const [hydratedProgress, setHydratedProgress] = useState(false);

  useEffect(() => {
    if (!session || readOnly || !navigator.onLine) return;
    const controller = new AbortController();
    fetchPracticeRecommendations(session, asof, controller.signal)
      .then((ids) => { if (!controller.signal.aborted) setRecommended(ids); })
      .catch(() => {});
    return () => controller.abort();
  }, [session, asof, readOnly]);

  function syncCaseFormState(caseDef, saved = null) {
    if (!caseDef) return;
    setChosenTier(saved?.answers?.tier || "");
    setChosenStep(saved?.answers?.step || "");
    const nextWt = String(saved?.answers?.weight_kg ?? caseDef.defaultInputs?.weight_kg ?? "");
    const nextHt = String(saved?.answers?.len_ht_cm ?? caseDef.defaultInputs?.len_ht_cm ?? "");
    setWeightInput(nextWt);
    setLenInput(nextHt);
    setSelectedScriptId(saved?.answers?.scriptId || "");
    setAudioPlayed(Boolean(saved?.answers?.audioPlayed));
    if (caseDef.requireL0TypoCaught && !saved) {
      const preview = runAbhyasCase(
        caseDef,
        { weight_kg: Number(nextWt), len_ht_cm: Number(nextHt), lang },
        { attempt: 1 },
      );
      const hasL0Warn = (preview.l0Check?.warnings?.length || 0) > 0;
      setTypoCaught(hasL0Warn);
      setEvalResult(hasL0Warn ? preview : null);
    } else {
      setTypoCaught(Boolean(saved?.answers?.typoCaught));
      setEvalResult(null);
    }
  }

  useEffect(() => {
    let cancelled = false;
    seedPracticeSandbox().then((map) => {
      if (!cancelled) {
        setProgressMap(map || {});
        setHydratedProgress(true);
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    syncCaseFormState(activeCase, activeCase ? progressMap[activeCase.case_id] : null);
  }, [selectedIdx, activeCase?.case_id, hydratedProgress]);

  const passedCount = ABHYAS_CASES.filter((c) => progressMap[c.case_id]?.passed).length;
  const allComplete = passedCount >= ABHYAS_CASES.length;
  const practiceSuggestions = recommended.length > 0
    ? recommended
    : ABHYAS_CASES.filter((item) => !progressMap[item.case_id]?.passed)
      .slice(0, 2).map((item) => item.case_id);
  const activeCaseAttempt = attemptsByCase[activeCase.case_id] || 0;
  const activeHintLevel = hintLevelByCase[activeCase.case_id] || 0;

  function speakText(scriptId, text) {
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

  function buildAnswersPayload() {
    return {
      tier: chosenTier,
      step: chosenStep,
      weight_kg: weightInput !== "" ? Number(weightInput) : undefined,
      len_ht_cm: lenInput !== "" ? Number(lenInput) : undefined,
      typoCaught,
      scriptId: selectedScriptId,
      audioPlayed,
      lang,
    };
  }

  function handleCheckL0Input() {
    const preview = runAbhyasCase(activeCase, buildAnswersPayload(), { attempt: 1 });
    if (preview.l0Check?.warnings?.length > 0 || preview.l0Check?.errors?.length > 0) {
      setTypoCaught(true);
    }
    setEvalResult(preview);
  }

  async function handleEvaluateCase() {
    if (readOnly) return;
    const nextAttempt = activeCaseAttempt + 1;
    const answers = buildAnswersPayload();
    const res = await submitAbhyasCaseAttempt({
      caseId: activeCase.case_id,
      answers,
      session,
      attempt: nextAttempt,
    });
    if (res.l0Check?.warnings?.length > 0) {
      setTypoCaught(true);
    }
    setAttemptsByCase((prev) => ({ ...prev, [activeCase.case_id]: nextAttempt }));
    if (!res.passed) {
      setHintLevelByCase((prev) => ({
        ...prev,
        [activeCase.case_id]: Math.max(prev[activeCase.case_id] || 0, Math.min(3, nextAttempt)),
      }));
    }
    setEvalResult(res);
    setCoachHint(null);
    if (!res.passed) {
      const caseId = activeCase.case_id;
      getPracticeHint(caseId, session)
        .then((hint) => { if (hint) setCoachHint({ caseId, hint }); })
        .catch(() => {});
    }
    if (res.passed) {
      if (session && navigator.onLine) void syncNow(session).catch(() => {});
      setProgressMap((prev) => ({
        ...prev,
        [activeCase.case_id]: { case_id: activeCase.case_id, passed: true, answers },
      }));
    }
  }

  async function handleResetSandbox() {
    if (readOnly) return;
    setResetting(true);
    try {
      await seedPracticeSandbox({ forceReset: true });
      setProgressMap({});
      setAttemptsByCase({});
      setHintLevelByCase({});
      syncCaseFormState(activeCase, null);
    } finally {
      setResetting(false);
    }
  }

  const hintsList = lang === "en" ? activeCase.hints_en : activeCase.hints_hi;
  const shownHint =
    activeHintLevel > 0 && hintsList?.length
      ? hintsList[Math.min(hintsList.length - 1, activeHintLevel - 1)]
      : "";

  return (
    <section className="stack" style={{ paddingBottom: "84px" }} aria-labelledby="abhyas-title">
      {/* Persistent mandatory orange Practice Sandbox banner */}
      <div
        className="warning-box row-between"
        role="status"
        style={{
          background: "#FFF4E5",
          border: "2px solid #EA580C",
          color: "#9A3412",
          padding: "10px 14px",
        }}
      >
        <strong style={{ fontSize: "13px", letterSpacing: "0.03em" }}>
          {tr("अभ्यास · Practice Sandbox (असली वार्ड डेटा पर कोई असर नहीं)", "अभ्यास · Practice Sandbox (Zero impact on real ward data)")}
        </strong>
        <button
          type="button"
          className="text-link-btn"
          style={{ color: "#9A3412", fontSize: "12px", padding: "2px 6px", display: "inline-flex", alignItems: "center", gap: "4px" }}
          disabled={readOnly || resetting}
          onClick={handleResetSandbox}
        >
          <RotateCcw size={13} aria-hidden="true" />
          <span>{tr("सैंडबॉक्स रीसेट", "Reset Practice")}</span>
        </button>
      </div>

      <div className="card stack">
        <div className="row-between">
          <h1 id="abhyas-title" className="page-title" style={{ display: "flex", alignItems: "center", gap: "8px" }}>
            <BookOpen size={22} aria-hidden="true" /> {tr("अभ्यास प्रशिक्षण (8 केस)", "Abhyas Training (8 Cases)")}
          </h1>
          <span className={allComplete ? "tier-inline tier-inline-GREEN" : "info-pill"}>
            {allComplete && <Award size={15} aria-hidden="true" />}
            <span>
              {allComplete
                ? tr("अभ्यास पूरा ✓ (8/8)", "Training Complete ✓ (8/8)")
                : tr(`${passedCount}/${ABHYAS_CASES.length} पूरे`, `${passedCount}/${ABHYAS_CASES.length} passed`)}
            </span>
          </span>
        </div>
        <p className="muted">
          {tr(
            "सभी 8 अभ्यास केस असली नियम इंजन पर चलते हैं और अलग practice_* स्टोर में सहेजे जाते हैं।",
            "All 8 cases run against the real evaluation engine in isolated practice_* storage with 0 outbox leaks.",
          )}
        </p>

        {!readOnly && <PracticeVoiceDrill />}
        {(recommended.length > 0 || practiceSuggestions.length > 0) && (
          <div className="stack">
            <strong>{tr("आपके लिए सुझाया गया अभ्यास", "Recommended practice")}</strong>
            {practiceSuggestions.map((caseId) => {
              const index = ABHYAS_CASES.findIndex((item) => item.case_id === caseId);
              if (index < 0) return null;
              return <button key={caseId} type="button" className="secondary-btn" onClick={() => setSelectedIdx(index)}>
                {tr(ABHYAS_CASES[index].title_hi, ABHYAS_CASES[index].title_en)}
              </button>;
            })}
          </div>
        )}
        {/* 8-Tile Case Selector Grid */}
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fill, minmax(150px, 1fr))",
            gap: "8px",
          }}
        >
          {ABHYAS_CASES.map((c, idx) => {
            const isPassed = Boolean(progressMap[c.case_id]?.passed);
            const isSelected = idx === selectedIdx;
            return (
              <button
                key={c.case_id}
                type="button"
                className={isSelected ? "primary-btn" : "secondary-btn"}
                style={{
                  padding: "10px",
                  textAlign: "left",
                  display: "flex",
                  flexDirection: "column",
                  gap: "4px",
                  borderColor: !isSelected && isPassed ? "#16A34A" : undefined,
                }}
                onClick={() => setSelectedIdx(idx)}
              >
                <span className="row-between" style={{ width: "100%", fontSize: "12px" }}>
                  <span>{lang === "en" ? c.pillar_en : c.pillar_hi}</span>
                  {isPassed && <CheckCircle2 size={14} aria-hidden="true" />}
                </span>
                <strong style={{ fontSize: "13px", lineHeight: 1.25 }}>
                  {lang === "en" ? c.child.name : c.child.name_hi} ({c.age_pillar})
                </strong>
              </button>
            );
          })}
        </div>
      </div>

      {/* Active Case Runner */}
      {activeCase && (
        <article className="hero-card stack" style={{ borderColor: "#EA580C" }}>
          <div className="row-between">
            <span className="info-pill" style={{ background: "#FFF4E5", color: "#9A3412", borderColor: "#FDBA74" }}>
              {tr("अभ्यास केस", "Practice Case")} · {lang === "en" ? activeCase.pillar_en : activeCase.pillar_hi}
            </span>
            {progressMap[activeCase.case_id]?.passed && (
              <span className="tier-inline tier-inline-GREEN">
                <CheckCircle2 size={15} aria-hidden="true" />
                <span>{tr("उत्तीर्ण ✓", "Passed ✓")}</span>
              </span>
            )}
          </div>

          <strong>{tr(activeCase.title_hi, activeCase.title_en)}</strong>
          <p>{tr(activeCase.scenario_hi, activeCase.scenario_en)}</p>

          {(() => {
            const measList = activeCase.measurements || [];
            const latestM = measList[measList.length - 1];
            const overdueImm = (activeCase.immunisation || []).filter((im) => im.status === "OVERDUE").length;
            const missedThrCnt = (activeCase.thr || []).filter((t) => !t.collected).length;
            const lethargicCnt = (activeCase.attendance || []).filter((a) => a.lethargic).length;
            return (
              <div className="action-box stack" style={{ gap: "6px", background: "#FFFBF5", borderColor: "#FDBA74" }}>
                <strong style={{ fontSize: "13px", color: "#9A3412" }}>
                  {tr("बच्चे का क्लिनिकल विवरण (Embedded Child Record)", "Embedded Child Vitals & Context")}
                </strong>
                <div className="pill-row" style={{ gap: "6px", flexWrap: "wrap" }}>
                  <span className="info-pill">
                    {activeCase.age_pillar} · {activeCase.child.sex === "F" ? tr("बालिका", "Girl") : tr("बालक", "Boy")}
                  </span>
                  {latestM && (
                    <span className="info-pill">
                      {tr("वजन", "Wt")}: {latestM.weight_kg} {tr("किग्रा", "kg")} · {tr("लंबाई", "Ht")}: {latestM.len_ht_cm} {tr("सेमी", "cm")}
                    </span>
                  )}
                  {latestM?.muac_cm != null && (
                    <span className="info-pill">MUAC: {latestM.muac_cm} {tr("सेमी", "cm")}</span>
                  )}
                  {latestM?.z_wfh != null && (
                    <span className="info-pill">WHZ: {latestM.z_wfh}</span>
                  )}
                  {latestM?.oedema && (
                    <span className="tier-inline tier-inline-RED">{tr("सूजन (Oedema): हाँ", "Oedema: YES")}</span>
                  )}
                  {overdueImm > 0 && (
                    <span className="info-pill">{tr(`टीका बकाया: ${overdueImm}`, `Overdue Vaccine: ${overdueImm}`)}</span>
                  )}
                  {missedThrCnt > 0 && (
                    <span className="info-pill">{tr(`THR छूटा: ${missedThrCnt}`, `Missed THR: ${missedThrCnt}`)}</span>
                  )}
                  {lethargicCnt > 0 && (
                    <span className="tier-inline tier-inline-YELLOW">{tr(`सुस्ती दिन: ${lethargicCnt}`, `Lethargic days: ${lethargicCnt}`)}</span>
                  )}
                </div>
              </div>
            );
          })()}

          {(activeCase.interactiveMode === "MEASURE_TYPO" || activeCase.interactiveMode === "CLOSURE_REMEASURE") && (
            <div className="action-box stack" style={{ gap: "8px" }}>
              <strong>{tr("अभ्यास माप दर्ज करें (L0 + इंजन जाँच)", "Enter Practice Measurement (L0 + Real Engine)")}</strong>
              <div className="row-between" style={{ gap: "8px" }}>
                <label className="field" style={{ flex: 1 }}>
                  <span>{tr("वजन (किग्रा)", "Weight (kg)")}</span>
                  <input
                    type="number"
                    step="0.1"
                    className="plain-input"
                    value={weightInput}
                    onChange={(e) => setWeightInput(e.target.value)}
                  />
                </label>
                <label className="field" style={{ flex: 1 }}>
                  <span>{tr("लंबाई (सेमी)", "Length (cm)")}</span>
                  <input
                    type="number"
                    step="0.1"
                    className="plain-input"
                    value={lenInput}
                    onChange={(e) => setLenInput(e.target.value)}
                  />
                </label>
              </div>
              <button type="button" className="secondary-btn" onClick={handleCheckL0Input}>
                {tr("माप L0 जाँच देखें", "Preview L0 Check")}
              </button>
              {evalResult?.l0Check?.errors?.length > 0 && (
                <div className="warning-box" role="alert" style={{ borderColor: "var(--tier-red)", background: "#FEF2F2", color: "#991B1B" }}>
                  {evalResult.l0Check.errors.map((err, i) => (
                    <p key={i} style={{ margin: 0, fontSize: "13px" }}>{err}</p>
                  ))}
                </div>
              )}
              {evalResult?.l0Check?.warnings?.length > 0 && (
                <div className="warning-box" role="alert">
                  {evalResult.l0Check.warnings.map((w, i) => (
                    <p key={i} style={{ margin: 0, fontSize: "13px" }}>{w}</p>
                  ))}
                </div>
              )}
            </div>
          )}

          {activeCase.interactiveMode === "SUNAIYE" && (
            <div className="action-box stack" style={{ gap: "8px" }}>
              <strong>{tr("1. सही 'सुनिए' परामर्श ऑडियो चुनें व चलाएँ:", "1. Select & Play Matching Sunaiye Audio:")}</strong>
              <select
                className="plain-input"
                value={selectedScriptId}
                onChange={(e) => setSelectedScriptId(e.target.value)}
              >
                <option value="">{tr("-- स्क्रिप्ट चुनें --", "-- Choose Script --")}</option>
                {sunaiyeScripts.map((sc) => (
                  <option key={sc.script_id} value={sc.script_id}>
                    {sc.script_id}: {sc.title_hi}
                  </option>
                ))}
              </select>
              {selectedScriptId && (
                <button
                  type="button"
                  className="secondary-btn"
                  aria-pressed={speakingId === selectedScriptId}
                  style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}
                  onClick={() => {
                    const sc = sunaiyeScripts.find((s) => s.script_id === selectedScriptId);
                    if (sc) {
                      const started = speakText(sc.script_id, sc.script_hi);
                      if (started) setAudioPlayed(true);
                    }
                  }}
                >
                  {speakingId === selectedScriptId ? (
                    <Square size={15} aria-hidden="true" />
                  ) : (
                    <Play size={15} aria-hidden="true" />
                  )}
                  <span>
                    {speakingId === selectedScriptId
                      ? tr("रोकें", "Stop")
                      : audioPlayed
                        ? tr("ऑडियो चलाया गया ✓", "Audio Played ✓")
                        : tr("▶ ऑडियो सुनें", "▶ Play Audio")}
                  </span>
                </button>
              )}
            </div>
          )}

          <div className="stack" style={{ gap: "6px" }}>
            <strong style={{ fontSize: "14px" }}>{tr("सही जोखिम श्रेणी चुनें:", "Select Expected Risk Tier:")}</strong>
            <div className="pill-row">
              {[
                { code: "GREEN", label: tr("सामान्य (GREEN)", "Healthy (GREEN)") },
                { code: "YELLOW", label: tr("ध्यान दें (YELLOW)", "Watch (YELLOW)") },
                { code: "RED", label: tr("तुरंत रेफर (RED)", "Urgent Refer (RED)") },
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
          </div>

          <div className="stack" style={{ gap: "6px" }}>
            <strong style={{ fontSize: "14px" }}>{tr("अगला कदम चुनें:", "Select Best Follow-Up Action:")}</strong>
            <select
              className="plain-input"
              value={chosenStep}
              onChange={(e) => setChosenStep(e.target.value)}
            >
              <option value="">{tr("-- सही कदम चुनें --", "-- Choose Action --")}</option>
              {PRACTICE_STEP_OPTIONS.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {lang === "en" ? opt.en : opt.hi}
                </option>
              ))}
            </select>
          </div>

          <div className="row-between" style={{ gap: "8px" }}>
            <button
              type="button"
              className="primary-btn"
              style={{ flex: 1 }}
              disabled={readOnly}
              onClick={handleEvaluateCase}
            >
              {readOnly ? tr("रीप्ले में बंद", "Read-Only in Replay") : tr("जांचें ✓", "Check Answer ✓")}
            </button>
            <button
              type="button"
              className="secondary-btn"
              style={{ width: "auto", display: "inline-flex", alignItems: "center", gap: "6px" }}
              onClick={() =>
                setHintLevelByCase((prev) => ({
                  ...prev,
                  [activeCase.case_id]: Math.min(3, (prev[activeCase.case_id] || 0) + 1),
                }))
              }
            >
              <HelpCircle size={15} aria-hidden="true" />
              <span>
                {activeHintLevel >= 2
                  ? tr("उत्तर देखें", "Show Answer")
                  : tr(`संकेत (${activeHintLevel + 1}/3)`, `Hint (${activeHintLevel + 1}/3)`)}
              </span>
            </button>
          </div>

          {evalResult && (
            <div
              className="action-box stack"
              style={{
                borderColor: evalResult.passed ? "var(--tier-green)" : "var(--tier-yellow)",
                gap: "4px",
              }}
            >
              <strong style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                <CheckCircle2 size={16} aria-hidden="true" />
                {evalResult.passed
                  ? tr("शाबाश! बिल्कुल सही निर्णय", "Passed! Accurate clinical decision")
                  : tr(
                    `असली इंजन परिणाम: ${evalResult.actualRisk?.tier || "—"} (${evalResult.actualRisk?.trigger || "ROUTINE"})`,
                    `Real engine output: ${evalResult.actualRisk?.tier || "—"} (${evalResult.actualRisk?.trigger || "ROUTINE"})`,
                  )}
              </strong>
              <p className="muted" style={{ color: "var(--text-high-contrast)" }}>
                {evalResult.feedback}
              </p>
            </div>
          )}

          {shownHint && (
            <div className="card" style={{ background: "#FFFBEB", borderColor: "#FCD34D", padding: "10px 12px" }}>
              <p style={{ margin: 0, fontSize: "13px", color: "#78350F" }}>{shownHint}</p>
              {!evalResult?.passed && coachHint?.caseId === activeCase.case_id && (
                <p className="muted">
                  {tr(coachHint.hint.answer_hi, coachHint.hint.answer_en || coachHint.hint.answer_hi)}
                  {" · "}{coachHint.hint.citations?.[0]?.source}
                </p>
              )}
            </div>
          )}
        </article>
      )}

      <MeraPrabhaavCard
        evaluatedChildren={evaluatedChildren}
        detailsMap={detailsMap}
        wardInfo={wardInfo}
        session={session}
        asof={asof}
      />

      <div className="card stack">
        <h3>{tr("सुनिए — परिवार परामर्श स्क्रिप्ट पुस्तकालय", "Sunaiye — Family Counselling Script Library")}</h3>
        <div className="timeline-list">
          {sunaiyeScripts.slice(0, 5).map((sc) => (
            <div key={sc.script_id} className="timeline-row stack">
              <div className="row-between">
                <strong>{sc.title_hi}</strong>
                <button
                  type="button"
                  className="secondary-btn"
                  aria-pressed={speakingId === sc.script_id}
                  style={{ width: "auto", padding: "6px 10px", display: "inline-flex", alignItems: "center", gap: "4px" }}
                  onClick={() => speakText(sc.script_id, sc.script_hi)}
                >
                  <Volume2 size={15} aria-hidden="true" />
                  <span>{speakingId === sc.script_id ? tr("बोल रहा है...", "Speaking...") : tr("सुनें", "Listen")}</span>
                </button>
              </div>
              <p className="muted" style={{ color: "var(--text-high-contrast)" }}>
                {sc.key_takeaway_hi}
              </p>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
