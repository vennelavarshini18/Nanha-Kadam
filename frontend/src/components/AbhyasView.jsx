import { fetchPracticeRecommendations, getPracticeHint } from "../lib/abhyasCoach.js";
import { syncNow } from "../lib/syncClient.js";
import PracticeVoiceDrill from "./PracticeVoiceDrill.jsx";
import { useEffect, useRef, useState } from "react";
import { AlertCircle, AlertTriangle, BookOpen, Check, CheckCircle2, HelpCircle, Play, RotateCcw, Square, Volume2 } from "lucide-react";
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
import "../styles/abhyas.css";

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
  isOnline,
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
      setEvalResult(hasL0Warn ? { ...preview, isPreview: true } : null);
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
    const english = lang === "en" ? SCRIPT_EN[scriptId]?.script_en : null;
    return speechControllerRef.current.toggle(scriptId, english || text, { lang: english ? "en-IN" : "hi-IN" });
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
    setEvalResult({ ...preview, isPreview: true });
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
  const tierChoices = [
    { code: "GREEN", label: tr("सामान्य", "Healthy"), Icon: CheckCircle2 },
    { code: "YELLOW", label: tr("ध्यान दें", "Watch"), Icon: AlertCircle },
    { code: "RED", label: tr("तुरंत रेफर", "Urgent"), Icon: AlertTriangle },
  ];
  const resultTier = tierChoices.find(({ code }) => code === evalResult?.actualRisk?.tier);
  const latestMeasurement = activeCase.measurements?.at(-1);
  const overdueVaccines = activeCase.immunisation?.filter((row) => row.status === "OVERDUE").length ?? 0;
  const missedRations = activeCase.thr?.filter((row) => !row.collected).length ?? 0;
  const lethargicDays = activeCase.attendance?.filter((row) => row.lethargic).length ?? 0;
  const measurementMessages = [
    ...(evalResult?.l0Check?.errors ?? []), ...(evalResult?.l0Check?.warnings ?? []),
  ];

  return (
    <section className="abhyas stack" aria-labelledby="abhyas-title">
      <header className="abhyas-header row-between">
        <div className="abhyas-heading">
          <span className="abhyas-heading-icon"><BookOpen size={23} aria-hidden="true" /></span>
          <div>
            <h1 id="abhyas-title" className="page-title">{tr("अभ्यास प्रशिक्षण", "Abhyas Training")}</h1>
            <p className="abhyas-sandbox">
              {tr("अभ्यास सैंडबॉक्स · काल्पनिक वार्ड रिकॉर्ड", "Practice sandbox · Sample ward records")}
            </p>
          </div>
        </div>
        <button
          type="button"
          className="text-link-btn abhyas-reset"
          disabled={readOnly || resetting}
          onClick={handleResetSandbox}
        >
          <RotateCcw size={13} aria-hidden="true" />
          <span>{tr("सैंडबॉक्स रीसेट", "Reset Practice")}</span>
        </button>
      </header>

      <section className="abhyas-panel abhyas-catalog stack" aria-labelledby="abhyas-cases">
        <div className="row-between">
          <h2 id="abhyas-cases">{tr("अभ्यास केस", "Practice cases")}</h2>
          <div className="abhyas-progress" data-complete={allComplete}>
            <progress value={passedCount} max={ABHYAS_CASES.length}
              aria-label={tr("अभ्यास की प्रगति", "Practice progress")} />
            <span>
              {tr(`${passedCount}/${ABHYAS_CASES.length} पूरे`, `${passedCount}/${ABHYAS_CASES.length} passed`)}
            </span>
          </div>
        </div>
        <div className="abhyas-case-grid">
          {ABHYAS_CASES.map((c, idx) => {
            const isPassed = Boolean(progressMap[c.case_id]?.passed);
            const isSelected = idx === selectedIdx;
            return (
              <button
                key={c.case_id}
                type="button"
                className="abhyas-case-select"
                aria-pressed={isSelected}
                onClick={() => setSelectedIdx(idx)}
              >
                <span className="abhyas-case-topic">
                  <span>{lang === "en" ? c.pillar_en : c.pillar_hi}</span>
                  {isPassed && <CheckCircle2 className="abhyas-complete-icon" size={16} role="img"
                    aria-label={tr("उत्तीर्ण", "Passed")} />}
                </span>
                <strong>
                  {(lang === "en" ? c.child.name : c.child.name_hi)
                    .replace(/(?:\s*\((?:Practice|अभ्यास[^)]*)\)|\s+Practice)$/i, "")}
                </strong>
                <small>{c.age_pillar}{!isPassed && practiceSuggestions.includes(c.case_id)
                  ? tr(" · सुझाया गया", " · Suggested") : ""}</small>
              </button>
            );
          })}
        </div>
      </section>

      <article className="abhyas-panel abhyas-exercise" aria-labelledby="abhyas-exercise-title">
        <header className="abhyas-exercise-heading row-between">
          <h2 id="abhyas-exercise-title">{tr(activeCase.title_hi, activeCase.title_en)}</h2>
          {progressMap[activeCase.case_id]?.passed && (
            <span className="tier-pill tier-GREEN">
              <CheckCircle2 size={15} aria-hidden="true" /> {tr("उत्तीर्ण", "Passed")}
            </span>
          )}
        </header>

        <div className="abhyas-workspace">
          <div className="abhyas-record stack">
            <p className="abhyas-scenario">{tr(activeCase.scenario_hi, activeCase.scenario_en)}</p>
            <div className="abhyas-context stack">
              <h3>{tr("बच्चे का विवरण", "Child record")}</h3>
              <div className="pill-row">
                <span className="info-pill">
                  {activeCase.age_pillar} · {activeCase.child.sex === "F" ? tr("बालिका", "Girl") : tr("बालक", "Boy")}
                </span>
                {latestMeasurement && (
                  <span className="info-pill">
                    {tr("वजन", "Wt")} {latestMeasurement.weight_kg} {tr("किग्रा", "kg")} · {tr("लंबाई", "Ht")} {latestMeasurement.len_ht_cm} {tr("सेमी", "cm")}
                  </span>
                )}
                {latestMeasurement?.muac_cm != null && (
                  <span className="info-pill">MUAC {latestMeasurement.muac_cm} {tr("सेमी", "cm")}</span>
                )}
                {latestMeasurement?.z_wfh != null && (
                  <span className="info-pill">WHZ {latestMeasurement.z_wfh}</span>
                )}
                {latestMeasurement?.oedema && (
                  <span className="tier-pill tier-RED">{tr("सूजन है", "Oedema recorded")}</span>
                )}
                {overdueVaccines > 0 && (
                  <span className="tier-pill tier-YELLOW">{tr("टीका बकाया", "Overdue vaccines")} · {overdueVaccines}</span>
                )}
                {missedRations > 0 && (
                  <span className="tier-pill tier-YELLOW">{tr("THR छूटा", "Missed THR")} · {missedRations}</span>
                )}
                {lethargicDays > 0 && (
                  <span className="tier-pill tier-YELLOW">{tr("सुस्ती के दिन", "Lethargic days")} · {lethargicDays}</span>
                )}
              </div>
            </div>
          </div>

          <div className="abhyas-response stack">
            {["MEASURE_TYPO", "CLOSURE_REMEASURE"].includes(activeCase.interactiveMode) && (
              <div className="abhyas-input-panel stack">
                <h3>{tr("अभ्यास माप", "Practice measurements")}</h3>
                <div className="abhyas-fields">
                  <label className="field">
                    <span>{tr("वजन (किग्रा)", "Weight (kg)")}</span>
                    <input
                      type="number" step="0.1" inputMode="decimal" className="plain-input" value={weightInput}
                      onChange={(event) => { setWeightInput(event.target.value); setEvalResult(null); }}
                    />
                  </label>
                  <label className="field">
                    <span>{tr("लंबाई (सेमी)", "Length (cm)")}</span>
                    <input
                      type="number" step="0.1" inputMode="decimal" className="plain-input" value={lenInput}
                      onChange={(event) => { setLenInput(event.target.value); setEvalResult(null); }}
                    />
                  </label>
                </div>
                <button type="button" className="secondary-btn abhyas-preview-btn" onClick={handleCheckL0Input}>
                  {tr("माप की जाँच करें", "Check measurements")}
                </button>
                {measurementMessages.length > 0 && (
                  <div className="abhyas-measurement-note stack" role="status"
                    data-risk-tier={evalResult.l0Check.errors.length ? "RED" : "YELLOW"}>
                    {measurementMessages.map((message) => <p key={message}>{message}</p>)}
                  </div>
                )}
                {evalResult?.isPreview && measurementMessages.length === 0 && (
                  <p className="abhyas-measurement-note" role="status" data-risk-tier="GREEN">
                    {tr("माप जाँच में कोई समस्या नहीं मिली।", "Measurement check passed.")}
                  </p>
                )}
              </div>
            )}

            {activeCase.interactiveMode === "SUNAIYE" && (
              <div className="abhyas-input-panel stack">
                <label className="field">
                  <span>{tr("सुनिए परामर्श ऑडियो", "Sunaiye counselling audio")}</span>
                  <select className="plain-input" value={selectedScriptId} onChange={(event) => setSelectedScriptId(event.target.value)}>
                    <option value="">{tr("स्क्रिप्ट चुनें", "Choose a script")}</option>
                    {sunaiyeScripts.map((sc) => (
                      <option key={sc.script_id} value={sc.script_id}>
                        {lang === "en" ? SCRIPT_EN[sc.script_id]?.title_en || sc.title_hi : sc.title_hi}
                      </option>
                    ))}
                  </select>
                </label>
                {selectedScriptId && (
                  <button
                    type="button"
                    className="secondary-btn abhyas-preview-btn"
                    aria-pressed={speakingId === selectedScriptId}
                    onClick={() => {
                      const sc = sunaiyeScripts.find((script) => script.script_id === selectedScriptId);
                      if (sc && speakText(sc.script_id, sc.script_hi)) setAudioPlayed(true);
                    }}
                  >
                    {speakingId === selectedScriptId ? <Square size={15} aria-hidden="true" /> : <Play size={15} aria-hidden="true" />}
                    {speakingId === selectedScriptId ? tr("रोकें", "Stop")
                      : audioPlayed ? tr("ऑडियो चलाया गया", "Audio played") : tr("ऑडियो सुनें", "Play audio")}
                  </button>
                )}
              </div>
            )}

            <fieldset className="abhyas-tier-field">
              <legend>{tr("जोखिम श्रेणी", "Risk tier")}</legend>
              <div className="abhyas-tiers">
                {tierChoices.map(({ code, label, Icon }) => (
                  <button key={code} type="button" className="abhyas-tier" data-risk-tier={code}
                    aria-pressed={chosenTier === code} onClick={() => setChosenTier(code)}>
                    <Icon size={18} aria-hidden="true" />
                    <span>{label}</span>
                  </button>
                ))}
              </div>
            </fieldset>

            <label className="field">
              <span>{tr("अगला कदम", "Follow-up action")}</span>
              <select className="plain-input" value={chosenStep} onChange={(event) => setChosenStep(event.target.value)}>
                <option value="">{tr("अगला कदम चुनें", "Choose an action")}</option>
                {PRACTICE_STEP_OPTIONS.map((opt) => (
                  <option key={opt.id} value={opt.id}>{lang === "en" ? opt.en : opt.hi}</option>
                ))}
              </select>
            </label>

            <div className="abhyas-actions">
              <button type="button" className="primary-btn" disabled={readOnly} onClick={handleEvaluateCase}>
                <Check size={18} aria-hidden="true" />
                {readOnly ? tr("रीप्ले में बंद", "Read-Only in Replay") : tr("जांचें", "Check Answer")}
              </button>
              <button
                type="button"
                className="secondary-btn"
                onClick={() => setHintLevelByCase((prev) => ({
                  ...prev,
                  [activeCase.case_id]: Math.min(3, (prev[activeCase.case_id] || 0) + 1),
                }))}
              >
                <HelpCircle size={15} aria-hidden="true" />
                {activeHintLevel >= 2 ? tr("उत्तर देखें", "Show Answer")
                  : tr("संकेत (" + (activeHintLevel + 1) + "/3)", "Hint (" + (activeHintLevel + 1) + "/3)")}
              </button>
            </div>

            {evalResult && !evalResult.isPreview && (
              <div className="abhyas-result stack" data-passed={evalResult.passed} aria-live="polite">
                <div className="row-between">
                  <strong>{evalResult.passed ? tr("उत्तीर्ण", "Passed") : tr("फिर कोशिश करें", "Try again")}</strong>
                  {resultTier && (
                    <span className="abhyas-result-tier" data-risk-tier={resultTier.code}>
                      <resultTier.Icon size={15} aria-hidden="true" />
                      {tr("इंजन का परिणाम", "Engine result")} · {resultTier.label}
                    </span>
                  )}
                </div>
                <p>{evalResult.feedback}</p>
              </div>
            )}

            {shownHint && (
              <div className="abhyas-hint stack">
                <p>{shownHint}</p>
                {!evalResult?.passed && coachHint?.caseId === activeCase.case_id && (
                  <p className="muted">
                    {tr(coachHint.hint.answer_hi, coachHint.hint.answer_en || coachHint.hint.answer_hi)}
                    {" · "}{coachHint.hint.citations?.[0]?.source}
                  </p>
                )}
              </div>
            )}
          </div>
        </div>
      </article>

      {!readOnly && <PracticeVoiceDrill />}

      <MeraPrabhaavCard
        evaluatedChildren={evaluatedChildren}
        detailsMap={detailsMap}
        wardInfo={wardInfo}
        session={session}
        asof={asof}
        readOnly={readOnly}
        isOnline={isOnline}
      />

      <details className="abhyas-panel abhyas-library">
        <summary>{tr("सुनिए — परिवार परामर्श", "Sunaiye counselling library")}</summary>
        <div className="timeline-list">
          {sunaiyeScripts.slice(0, 5).map((sc) => (
            <div key={sc.script_id} className="timeline-row stack">
              <div className="row-between">
                <strong>{lang === "en" ? SCRIPT_EN[sc.script_id]?.title_en || sc.title_hi : sc.title_hi}</strong>
                <button
                  type="button"
                  className="secondary-btn abhyas-preview-btn"
                  aria-pressed={speakingId === sc.script_id}
                  onClick={() => speakText(sc.script_id, sc.script_hi)}
                >
                  <Volume2 size={15} aria-hidden="true" />
                  {speakingId === sc.script_id ? tr("बोल रहा है...", "Speaking...") : tr("सुनें", "Listen")}
                </button>
              </div>
              <p className="muted">
                {lang === "en" ? SCRIPT_EN[sc.script_id]?.key_takeaway_en || sc.key_takeaway_hi : sc.key_takeaway_hi}
              </p>
            </div>
          ))}
        </div>
      </details>
    </section>
  );
}
