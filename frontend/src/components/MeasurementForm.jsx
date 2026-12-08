import { useEffect, useRef, useState } from "react";
import { ArrowLeft, CheckCircle2, ChevronDown, ChevronUp, HelpCircle, Mic, WifiOff } from "lucide-react";
import { buildSyncMeta, createId, db, ID_PREFIXES } from "../db/dexie.js";
import { isFeatureEnabled } from "../lib/features.js";
import { useLang } from "../lib/i18n.js";
import {
  ageDaysFromDob,
  ageMonthsFromDob,
  computeWhoWeightAtZ,
  computeWhoWfhZ,
  estimateApproxWfhZ,
  evaluateChildRisk,
  validateMeasurementPlausibility,
} from "../lib/riskEngine.js";
import { assessGrowthReading } from "../lib/kalmanGrowth.js";
import { indiaDate } from "../lib/calendarDate.js";
import { extractVoiceFields } from "../lib/syncClient.js";
import VoiceConfirmModal from "./VoiceConfirmModal.jsx";

function formatShortDate(iso, lang) {
  if (!iso) return "";
  try {
    return new Date(`${String(iso).slice(0, 10)}T00:00:00Z`).toLocaleDateString(
      lang === "en" ? "en-IN" : "hi-IN",
      {
        day: "numeric",
        month: "long",
      },
    );
  } catch {
    return String(iso).slice(0, 10);
  }
}

function readingComparison(value, previous, unit, lang) {
  const current = `${value.toFixed(1)} ${unit}`;
  if (!Number.isFinite(previous)) return current;
  const change = new Intl.NumberFormat(lang === "en" ? "en-IN" : "hi-IN", {
    signDisplay: "exceptZero", minimumFractionDigits: 1, maximumFractionDigits: 1,
  }).format(value - previous);
  return lang === "en"
    ? `${current} (${change} ${unit} from ${previous.toFixed(1)} ${unit})`
    : `${current} (${previous.toFixed(1)} ${unit} से बदलाव ${change} ${unit})`;
}

export default function MeasurementForm({
  child,
  prevMeas,
  measurements = [],
  isOnline = navigator.onLine,
  session = null,
  readOnly = false,
  onSaved,
  onCancel,
  backLabel = null,
}) {
  const { lang, tr, pickName } = useLang();
  const asof = indiaDate();
  const ageMonths = ageMonthsFromDob(child.dob, asof);
  const isUnder24m = ageDaysFromDob(child.dob, asof) < 731;
  const muacEligible = ageMonths >= 6;

  const [weightKg, setWeightKg] = useState("");
  const [lenHtCm, setLenHtCm] = useState("");
  const [muacCm, setMuacCm] = useState("");
  const [muacBand, setMuacBand] = useState(null);
  const muacBandEnabled = isFeatureEnabled("muac_band", false);
  const [oedema, setOedema] = useState(false);
  const [voiceText, setVoiceText] = useState("");
  const [showTypedVoice, setShowTypedVoice] = useState(false);
  const [showGuide, setShowGuide] = useState(false);
  const [listening, setListening] = useState(false);
  const [extracting, setExtracting] = useState(false);
  const [voiceDraft, setVoiceDraft] = useState(null);
  const [entryMethod, setEntryMethod] = useState("TYPED");
  const [readingFeedback, setReadingFeedback] = useState(null);
  const [firstReading, setFirstReading] = useState(null);
  const [recheck, setRecheck] = useState(null);
  const [formErrors, setErrors] = useState([]);
  const [audioUnavailable, setAudioUnavailable] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savedSuccess, setSavedSuccess] = useState(false);
  const warningSpeech = useRef(null);
  const guardianWarnings = readingFeedback?.[lang].warnings ?? [];
  const errors = [...formErrors, ...(readingFeedback?.[lang].errors ?? [])];

  useEffect(() => {
    setAudioUnavailable(false);
    return () => {
      if (warningSpeech.current) {
        warningSpeech.current = null;
        window.speechSynthesis.cancel();
      }
    };
  }, [lang]);

  function speakWarnings(warnings) {
    if (!("speechSynthesis" in window) || !warnings.length) return;
    const synth = window.speechSynthesis;
    const locale = lang === "en" ? "en-IN" : "hi-IN";
    const voices = synth.getVoices();
    const voice = voices.find((candidate) => candidate.lang.toLowerCase() === locale.toLowerCase())
      || voices.find((candidate) => candidate.lang.toLowerCase().split("-")[0] === lang);
    warningSpeech.current = null;
    synth.cancel();
    if (!voice && voices.length && lang === "hi") {
      setAudioUnavailable(true);
      return;
    }
    const utterance = new SpeechSynthesisUtterance(warnings.join(" "));
    utterance.lang = locale;
    utterance.rate = 0.95;
    if (voice) utterance.voice = voice;
    warningSpeech.current = utterance;
    utterance.onend = () => {
      if (warningSpeech.current === utterance) warningSpeech.current = null;
    };
    utterance.onerror = () => {
      if (warningSpeech.current !== utterance) return;
      warningSpeech.current = null;
      setAudioUnavailable(true);
    };
    setAudioUnavailable(false);
    synth.speak(utterance);
  }

  async function processTranscript(transcript, method = "VOICE") {
    if (!transcript.trim()) return;
    setExtracting(true);
    try {
      const extracted = await extractVoiceFields({
        transcript,
        session,
        childRef: child.name_hi || child.name || "",
        prevWeightKg: prevMeas?.weight_kg ?? null,
      });
      setVoiceDraft({ transcript, extracted, method });
    } finally {
      setExtracting(false);
    }
  }

  function handleVoiceCapture() {
    if (!isOnline) {
      setShowTypedVoice(true);
      return;
    }
    const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRec) {
      setShowTypedVoice(true);
      setErrors([
        tr(
          "इस ब्राउज़र में बोलकर भरने की सुविधा उपलब्ध नहीं है — कृपया नीचे लिखें।",
          "Voice input is unavailable in this browser — please type below.",
        ),
      ]);
      return;
    }

    setErrors([]);
    const recognition = new SpeechRec();
    recognition.lang = "hi-IN";
    recognition.interimResults = false;
    recognition.maxAlternatives = 1;

    setListening(true);
    recognition.onresult = (event) => {
      const transcript = event.results?.[0]?.[0]?.transcript || "";
      setVoiceText(transcript);
      setListening(false);
      processTranscript(transcript, "VOICE");
    };
    recognition.onerror = () => {
      setListening(false);
      setShowTypedVoice(true);
      setErrors([
        tr(
          "आवाज़ पहचानने में समस्या आई — कृपया नीचे मान भरें।",
          "Could not recognize speech — please type values below.",
        ),
      ]);
    };
    recognition.onend = () => setListening(false);
    recognition.start();
  }

  function handleApplyTranscript() {
    if (!voiceText.trim()) return;
    processTranscript(voiceText, "VOICE");
  }

  async function persistMeasurement(guardianAccepted) {
    if (readOnly) return;
    setSaving(true);
    try {
      const wt = Number(Number(weightKg).toFixed(1));
      const ht = Number(Number(lenHtCm).toFixed(1));
      const muac =
        muacEligible && muacCm !== "" ? Number(Number(muacCm).toFixed(1)) : null;

      const nowIso = new Date().toISOString();
      const today = indiaDate(new Date(nowIso));
      const measId = createId(ID_PREFIXES.measurements);
      const meta = buildSyncMeta({ updated_at: nowIso });
      const ageDays = ageDaysFromDob(child.dob, today);
      const measType = ageDays < 731 ? "LENGTH" : "HEIGHT";
      const zWfh = estimateApproxWfhZ(wt, ht, prevMeas, {
        sex: child.sex || "M",
        ageDays,
        measType,
      });

      const provisionalMeas = {
        meas_id: measId,
        child_id: child.child_id,
        ward_id: child.ward_id,
        month_idx: (prevMeas?.month_idx ?? 0) + 1,
        date: today,
        measured_at: nowIso,
        age_days: ageDays,
        age_months: ageMonthsFromDob(child.dob, today),
        weight_kg: wt,
        len_ht_cm: ht,
        meas_type: measType,
        muac_cm: muac,
        muac_band: muacEligible && muacBandEnabled ? muacBand : null,
        oedema,
        z_wfh: zWfh,
        z_wfa: prevMeas?.z_wfa ?? null,
        z_hfa: prevMeas?.z_hfa ?? null,
        z_muac: prevMeas?.z_muac ?? null,
        l1_class: "NORMAL",
        tier: "GREEN",
        is_scripted: Boolean(child.is_scripted),
        is_practice: Boolean(child.is_practice),
        ...meta,
      };

      const existingMeas = await db.measurements.where("child_id").equals(child.child_id).toArray();
      const scored = evaluateChildRisk({
        child,
        measurements: [...existingMeas, provisionalMeas],
        asof: today,
      });
      provisionalMeas.l1_class = scored.l1Class;
      provisionalMeas.tier = scored.tier;

      const auditRow = {
        meas_id: measId,
        entered_by: session?.userId || `usr_aww_${child.ward_id.replace("ward_", "")}`,
        entered_at: nowIso,
        entry_method: entryMethod,
        device_id: "pwa_local",
        edited_from: prevMeas ? JSON.stringify({ weight_kg: prevMeas.weight_kg, len_ht_cm: prevMeas.len_ht_cm }) : null,
        guardian_msg: [
          ...guardianWarnings,
          firstReading && `First reading: ${firstReading.weight} kg / ${firstReading.height} cm. Saved: ${wt} kg / ${ht} cm.`,
        ].filter(Boolean).join(" | ") || null,
        accepted: guardianAccepted,
        ...meta,
      };

      const syncRows = [
        {
          queue_id: createId(ID_PREFIXES.sync_queue),
          table: "measurements",
          record_id: measId,
          operation: "UPSERT",
          status: "PENDING",
          created_at: nowIso,
          payload: { ...provisionalMeas, entry_method: entryMethod, edited_from: auditRow.edited_from },
          ...meta,
        },
      ];

      const openOrDoneActions = (
        await db.actions.where("child_id").equals(child.child_id).toArray()
      ).filter((a) => a.status === "OPEN" || a.status === "DONE");

      const updatedActions = openOrDoneActions.map((a) => {
        const actMeta = buildSyncMeta({
          updated_at: nowIso,
          version: (a.version ?? 1) + 1,
          client_uuid: a.client_uuid,
        });
        const updatedAction = {
          ...a,
          status: "RE_MEASURED",
          resolved_at: nowIso,
          ...actMeta,
        };
        syncRows.push({
          queue_id: createId(ID_PREFIXES.sync_queue),
          table: "actions",
          record_id: updatedAction.action_id,
          operation: "UPSERT",
          status: "PENDING",
          created_at: nowIso,
          payload: updatedAction,
          ...actMeta,
        });
        return updatedAction;
      });

      await db.transaction(
        "rw",
        db.measurements,
        db.measurement_audit,
        db.actions,
        db.sync_queue,
        async () => {
          await db.measurements.put(provisionalMeas);
          await db.measurement_audit.put(auditRow);
          if (updatedActions.length > 0) {
            await db.actions.bulkPut(updatedActions);
          }
          await db.sync_queue.bulkPut(syncRows);
        },
      );

      setSavedSuccess(true);
      setTimeout(() => {
        onSaved();
      }, 1200);
    } catch (err) {
      console.error("Failed to save measurement:", err);
      setErrors([tr("माप सहेजने में समस्या आई।", "Failed to save measurement.")]);
      setSaving(false);
    }
  }

  function handleSubmit(e) {
    e.preventDefault();
    if (recheck || saving || readOnly) return;
    const parsed = {
      weight_kg: Number(weightKg),
      len_ht_cm: Number(lenHtCm),
      muac_cm: muacEligible && muacCm !== "" ? Number(muacCm) : null,
      muac_band: muacEligible && muacBandEnabled ? muacBand : null,
    };

    const hi = validateMeasurementPlausibility(parsed, prevMeas, ageMonths, "hi");
    const en = validateMeasurementPlausibility(parsed, prevMeas, ageMonths, "en");
    const signature = JSON.stringify(parsed);
    setErrors([]);
    if (hi.errors.length) {
      setReadingFeedback({ signature, hi, en });
      return;
    }

    const reference = {
      sex: child.sex, ageDays: ageDaysFromDob(child.dob, asof),
      lenHtCm: parsed.len_ht_cm, measType: isUnder24m ? "LENGTH" : "HEIGHT",
    };
    const z = computeWhoWfhZ({ ...reference, weightKg: parsed.weight_kg });
    const trend = assessGrowthReading(measurements, asof, z);
    if (trend?.needsRecheck) {
      const low = computeWhoWeightAtZ(trend.expected - trend.recheckDelta, reference);
      const high = computeWhoWeightAtZ(trend.expected + trend.recheckDelta, reference);
      const previousLength = prevMeas?.meas_type === reference.measType ? prevMeas.len_ht_cm : null;
      for (const [language, feedback] of [["hi", hi], ["en", en]]) {
        const english = language === "en";
        const heightLabel = isUnder24m ? (english ? "Length" : "लंबाई") : (english ? "Height" : "ऊँचाई");
        const weight = readingComparison(parsed.weight_kg, prevMeas?.weight_kg, english ? "kg" : "किलोग्राम", language);
        const length = readingComparison(parsed.len_ht_cm, previousLength, english ? "cm" : "सेंटीमीटर", language);
        let forecast;
        if (low != null && high != null) {
          forecast = english
            ? `At the entered ${heightLabel.toLowerCase()}, the model expected roughly ${low.toFixed(1)}–${high.toFixed(1)} kg.`
            : `इस ${heightLabel} पर मॉडल का अनुमानित वजन लगभग ${low.toFixed(1)} से ${high.toFixed(1)} किलोग्राम है।`;
        } else {
          forecast = english
            ? `The weight-for-${heightLabel.toLowerCase()} z-score is ${z.toFixed(2)}. The model expected ${trend.expected.toFixed(2)}.`
            : `मापा गया वृद्धि स्कोर ${z.toFixed(2)} है। मॉडल का अनुमान ${trend.expected.toFixed(2)} था।`;
        }
        feedback.warnings.unshift(english
          ? `Weight ${weight}. ${heightLabel} ${length}. ${forecast} Recheck both readings.`
          : `वजन ${weight}। ${heightLabel} ${length}। ${forecast} दोनों माप दोबारा जाँचें।`);
      }
    }
    if (hi.warnings.length && (readingFeedback?.signature !== signature || !guardianWarnings.length)) {
      setReadingFeedback({ signature, hi, en });
      speakWarnings(lang === "en" ? en.warnings : hi.warnings);
      return;
    }

    persistMeasurement(true);
  }

  const prevDateLabel = prevMeas ? formatShortDate(prevMeas.date || prevMeas.measured_at, lang) : "";
  const canSubmit = weightKg.trim() !== "" && lenHtCm.trim() !== "" && !saving;

  if (savedSuccess) {
    return (
      <section className="success-screen" role="status" aria-live="polite">
        <CheckCircle2 size={64} aria-hidden="true" />
        <h1 className="page-title">{tr("शाबाश! सहेज लिया गया", "Great! Saved")}</h1>
        <p className="muted">
          {tr(
            `${pickName(child)} का नया माप सुरक्षित हो गया है।`,
            `New measurement for ${pickName(child)} has been saved.`,
          )}
        </p>
      </section>
    );
  }

  return (
    <section className="stack" style={{ paddingBottom: "88px" }} aria-labelledby="measure-form-title">
      <div className="row-between">
        <button
          type="button"
          className="secondary-btn"
          onClick={onCancel}
          style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}
        >
          <ArrowLeft size={18} aria-hidden="true" />
          <span>{backLabel || tr("रद्द करें", "Cancel")}</span>
        </button>
        <span className="info-pill">
          {pickName(child)} ({ageMonths} {tr("माह", "mo")})
        </span>
        <span className="info-pill">{tr("माप की तारीख", "Measurement date")} · {asof}</span>
      </div>

      <h1 id="measure-form-title" className="page-title">
        {tr("माप दर्ज करें", "Record Measurement")}
      </h1>

      {/* Collapsed "कैसे मापें?" neutral guide */}
      <div className="stack">
        <button
          type="button"
          className="coach-toggle"
          aria-expanded={showGuide}
          onClick={() => setShowGuide((v) => !v)}
        >
          <span style={{ display: "inline-flex", alignItems: "center", gap: "8px" }}>
            <HelpCircle size={18} aria-hidden="true" />
            <span>{tr("कैसे मापें?", "How to measure?")}</span>
          </span>
          {showGuide ? <ChevronUp size={18} aria-hidden="true" /> : <ChevronDown size={18} aria-hidden="true" />}
        </button>
        {showGuide && (
          <div className="coach-body">
            {isUnder24m
              ? tr(
                  "2 वर्ष से छोटे बच्चे को इन्फैंटोमीटर पर सीधा लिटाकर सिर और एड़ी मिलाकर लंबाई नापें।",
                  "For children under 24 months, lay them flat on an infantometer with head and heels aligned to measure length.",
                )
              : tr(
                  "2 वर्ष या बड़े बच्चे को स्टैडियोमीटर पर सीधा खड़ा करके सिर, पीठ और एड़ी दीवार से मिलाकर ऊंचाई नापें। (यदि लेटकर नापी जाए तो ऊंचाई से 0.7 सेमी कम करके मानक तुलना होती है।)",
                  "For children 24+ months, stand them straight on a stadiometer with head, back, and heels against the board. (0.7 cm is adjusted if measured lying down.)",
                )}
            {muacEligible
              ? tr(
                  " बाएं हाथ के ऊपरी हिस्से के बीच में MUAC टेप से नापें।",
                  " Measure MUAC at the midpoint of the left upper arm.",
                )
              : tr(
                  " 6 माह से छोटे शिशु में MUAC नहीं लिया जाता।",
                  " MUAC is not taken for infants under 6 months.",
                )}
          </div>
        )}
      </div>

      {/* Merged Voice + Form card */}
      <div className="card stack">
        {!isOnline ? (
          <div className="offline-banner" style={{ display: "flex", alignItems: "center", gap: "8px", boxShadow: "none" }}>
            <WifiOff size={18} aria-hidden="true" />
            <span>{tr("आवाज़ के लिए इंटरनेट चाहिए", "Internet is needed for voice recognition")}</span>
          </div>
        ) : (
          <button
            type="button"
            className="secondary-btn"
            onClick={handleVoiceCapture}
            disabled={listening || extracting}
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              gap: "8px",
              background: "var(--brand-tint)",
              color: "var(--brand-primary)",
              boxShadow: "none",
            }}
          >
            <Mic size={20} aria-hidden="true" />
            <span>
              {listening
                ? tr("सुन रहे हैं...", "Listening...")
                : extracting
                  ? tr("मान निकाले जा रहे हैं...", "Extracting values...")
                  : tr("बोलकर भरें", "Fill by Voice")}
            </span>
          </button>
        )}

        {!showTypedVoice && isOnline ? (
          <button
            type="button"
            className="text-link-btn"
            onClick={() => setShowTypedVoice(true)}
          >
            {tr("टाइप करके भरें", "Type transcript instead")}
          </button>
        ) : (
          <div className="row-between">
            <input
              type="text"
              className="plain-input"
              style={{ flex: 1 }}
              value={voiceText}
              onChange={(e) => setVoiceText(e.target.value)}
              placeholder={tr("उदा: वजन 7.4 किलो, लंबाई 74 सेमी", "e.g. weight 7.4 kg, height 74 cm")}
            />
            <button
              type="button"
              className="secondary-btn"
              onClick={handleApplyTranscript}
              disabled={extracting}
            >
              {extracting ? "..." : tr("भरें", "Parse")}
            </button>
          </div>
        )}
      </div>

      <form id="measurement-form" onSubmit={handleSubmit} className="card stack" noValidate>
        <label className="field">
          <span>{tr("वजन *", "Weight *")}</span>
          <div className="input-wrap">
            <input
              type="number"
              className="appearance-none measurement-reading"
              inputMode="decimal"
              step="0.1"
              min="1.0"
              max="35.0"
              required
              value={weightKg}
              onChange={(e) => {
                setWeightKg(e.target.value);
                setReadingFeedback(null);
              }}
            />
            <span className="input-unit">{tr("किग्रा", "kg")}</span>
          </div>
          {prevMeas?.weight_kg != null && (
            <span className="muted">
              {tr("पिछली बार:", "Last:")} {prevMeas.weight_kg} {tr("किग्रा", "kg")}
              {prevDateLabel ? ` · ${prevDateLabel}` : ""}
            </span>
          )}
        </label>

        <label className="field">
          <span>
            {isUnder24m
              ? tr("लिटाकर लंबाई *", "Recumbent Length *")
              : tr("खड़े होकर ऊंचाई *", "Standing Height *")}
          </span>
          <div className="input-wrap">
            <input
              type="number"
              className="appearance-none measurement-reading"
              inputMode="decimal"
              step="0.1"
              min="40.0"
              max="130.0"
              required
              value={lenHtCm}
              onChange={(e) => {
                setLenHtCm(e.target.value);
                setReadingFeedback(null);
              }}
            />
            <span className="input-unit">{tr("सेमी", "cm")}</span>
          </div>
          {prevMeas?.len_ht_cm != null && (
            <span className="muted">
              {tr("पिछली बार:", "Last:")} {prevMeas.len_ht_cm} {tr("सेमी", "cm")}
              {prevDateLabel ? ` · ${prevDateLabel}` : ""}
            </span>
          )}
        </label>

        {muacEligible && (
          <div className="stack" style={{ gap: "8px" }}>
            <label className="field">
              <span>MUAC</span>
              <div className="input-wrap">
                <input
                  type="number"
                  inputMode="decimal"
                  step="0.1"
                  min="7.0"
                  max="25.0"
                  value={muacCm}
                  onChange={(e) => {
                    setMuacCm(e.target.value);
                    setReadingFeedback(null);
                  }}
                />
                <span className="input-unit">{tr("सेमी", "cm")}</span>
              </div>
              {prevMeas?.muac_cm != null && (
                <span className="muted">
                  {tr("पिछली बार:", "Last:")} {prevMeas.muac_cm} {tr("सेमी", "cm")}
                  {prevDateLabel ? ` · ${prevDateLabel}` : ""}
                </span>
              )}
            </label>

            {muacBandEnabled && (
              <div className="stack" style={{ gap: "4px" }}>
                <span className="muted" style={{ fontSize: "13px" }}>
                  {tr("या MUAC टेप का रंग चुनें:", "Or tap MUAC tape color:")}
                </span>
                <div className="pill-row" style={{ gap: "8px" }}>
                  {[
                    { code: "RED", label: tr("लाल (<11.5)", "RED (<11.5)"), bg: "#dc2626", fg: "#ffffff" },
                    { code: "YELLOW", label: tr("पीला (11.5–12.5)", "YELLOW (11.5–12.5)"), bg: "#d97706", fg: "#ffffff" },
                    { code: "GREEN", label: tr("हरा (≥12.5)", "GREEN (≥12.5)"), bg: "#16a34a", fg: "#ffffff" },
                  ].map((b) => {
                    const selected = muacBand === b.code;
                    return (
                      <button
                        key={b.code}
                        type="button"
                        aria-pressed={selected}
                        onClick={() => {
                          setMuacBand(selected ? null : b.code);
                          setReadingFeedback(null);
                        }}
                        style={{
                          flex: 1,
                          padding: "10px 8px",
                          borderRadius: "10px",
                          border: selected ? "3px solid #111827" : "1px solid transparent",
                          background: b.bg,
                          color: b.fg,
                          fontWeight: 700,
                          cursor: "pointer",
                        }}
                      >
                        {b.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}

        <label className="checkbox-row">
          <input
            type="checkbox"
            checked={oedema}
            onChange={(e) => setOedema(e.target.checked)}
          />
          <span>{tr("दोनों पैरों में सूजन है", "Bilateral pitting oedema present")}</span>
        </label>

        {errors.length > 0 && (
          <div className="error-box" role="alert">
            {errors.map((err, i) => (
              <p key={i} style={{ margin: 0 }}>{err}</p>
            ))}
          </div>
        )}

        {guardianWarnings.length > 0 && (
          <div className="warning-box" role="alert">
            <strong>{tr("डेटा जांच:", "Data Quality Check:")}</strong>
            {guardianWarnings.map((w, i) => (
              <p key={i} style={{ margin: "4px 0 0" }}>{w}</p>
            ))}
            {"speechSynthesis" in window && (
              <button type="button" className="text-link-btn" onClick={() => speakWarnings(guardianWarnings)}>
                {tr("चेतावनी सुनें", "Listen to warning")}
              </button>
            )}
            {audioUnavailable && <p role="status" className="muted">{tr(
              "इस ब्राउज़र में हिंदी आवाज़ उपलब्ध नहीं है। चेतावनी ऊपर पढ़ें।",
              "Speech playback is unavailable. Read the warning above.",
            )}</p>}
            <p className="muted" style={{ marginTop: "4px" }}>
              {tr(
                "यदि माप सही है तो नीचे से दोबारा सहेजें।",
                "If the measurement is accurate, tap Save again below.",
              )}
            </p>
          </div>
        )}
        {!recheck && (errors.length > 0 || guardianWarnings.length > 0) && canSubmit && (
          <button type="button" className="secondary-btn" onClick={() => {
            setFirstReading({ weight: weightKg, height: lenHtCm });
            setRecheck({ weight: "", height: "" });
          }}>{tr("दूसरा माप लें", "Take a second reading")}</button>
        )}
        {recheck && (
          <div className="stack action-box">
            <p>{tr("पहला माप", "First reading")} · {firstReading.weight} kg / {firstReading.height} cm</p>
            <label className="field">{tr("दोबारा वजन (किग्रा)", "Second weight (kg)")}
              <input type="number" className="appearance-none measurement-reading" min="1" max="35" step="0.1" value={recheck.weight}
                onChange={(e) => setRecheck({ ...recheck, weight: e.target.value })} />
            </label>
            <label className="field">{tr("दोबारा लंबाई या ऊँचाई (सेमी)", "Second length or height (cm)")}
              <input type="number" className="appearance-none measurement-reading" min="40" max="130" step="0.1" value={recheck.height}
                onChange={(e) => setRecheck({ ...recheck, height: e.target.value })} />
            </label>
            <button type="button" className="secondary-btn" disabled={!recheck.weight || !recheck.height} onClick={() => {
              setWeightKg(recheck.weight);
              setLenHtCm(recheck.height);
              setRecheck(null);
              setReadingFeedback(null);
            }}>{tr("दूसरा माप चुनें", "Use second reading")}</button>
            <button type="button" className="text-link-btn" onClick={() => {
              setWeightKg(firstReading.weight);
              setLenHtCm(firstReading.height);
              setRecheck(null);
            }}>{tr("पहला माप रखें", "Keep first reading")}</button>
          </div>
        )}
      </form>

      {voiceDraft && (
        <VoiceConfirmModal
          transcript={voiceDraft.transcript}
          extracted={voiceDraft.extracted}
          muacEligible={muacEligible}
          onCancel={() => setVoiceDraft(null)}
          onConfirm={(confirmed) => {
            if (confirmed.weightKg !== "") setWeightKg(confirmed.weightKg);
            if (confirmed.lenHtCm !== "") setLenHtCm(confirmed.lenHtCm);
            if (confirmed.muacCm !== "" && muacEligible) setMuacCm(confirmed.muacCm);
            setOedema(confirmed.oedema);
            setEntryMethod(voiceDraft.method);
            setReadingFeedback(null);
            setVoiceDraft(null);
          }}
        />
      )}

      <div className="sticky-bar">
        <button
          type="submit"
          form="measurement-form"
          className="primary-btn"
          disabled={!canSubmit || Boolean(recheck)}
          style={!canSubmit ? { opacity: 0.55, cursor: "not-allowed" } : undefined}
        >
          {saving
            ? tr("सहेजा जा रहा है...", "Saving...")
            : guardianWarnings.length > 0
              ? tr("हाँ, माप सही है — सहेजें", "Yes, Confirmed — Save")
              : tr("माप सहेजें", "Save Measurement")}
        </button>
      </div>
    </section>
  );
}
