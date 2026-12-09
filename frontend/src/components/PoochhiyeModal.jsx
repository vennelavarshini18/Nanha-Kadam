import { useEffect, useRef, useState } from "react";
import { AlertCircle, BookOpen, Mic, Send, Square, Volume2, X } from "lucide-react";
import guidelineKb from "../../../content/guideline_kb.json" with { type: "json" };
import { db } from "../db/dexie.js";
import { useFieldSpeech } from "../lib/fieldAssist.js";
import { useLang } from "../lib/i18n.js";
import { askPoochhiye } from "../lib/poochhiye.js";
import { createSpeechToggleController, selectLocalSpeechVoice } from "../lib/speechToggle.js";

const WARD_QUESTIONS = [
  ["मेरे वार्ड में कितने लाल बच्चे हैं?", "How many red children are in my ward?"],
  ["वार्ड में THR राशन की क्या स्थिति है?", "What is the ration status in my ward?"],
  ["किस बच्चे का टीका बकाया है?", "Which children have overdue vaccines?"],
];
const GUIDEBOOK_QUESTIONS = [
  ["6 महीने पर क्या खिलाएं?", "What to feed at 6 months?"],
  ["दस्त में ORS और जिंक कैसे दें?", "How to give ORS and Zinc in diarrhoea?"],
  ["MUAC कब और कैसे नापते हैं?", "When & how to measure MUAC?"],
  ["NRC में बच्चे को कब भेजें?", "When to refer to NRC?"],
];
const MODES = {
  CLARIFY_CHILD: ["बच्चे का नाम चुनें", "Choose a child"],
  CLARIFY_WEIGHT: ["वजन की इकाई चुनें", "Confirm the weight unit"],
  CHILD_RECORD: ["बच्चे का रिकॉर्ड", "Child record"],
  OFFLINE_KB: ["ऑफ़लाइन गाइडबुक से जवाब", "Answer from the offline guidebook"],
  WARD_FACTS: ["वार्ड रिकॉर्ड का जवाब", "Ward records answer"],
  WARD_KB: ["वार्ड और गाइडबुक का जवाब", "Ward and guidebook answer"],
};
const SOURCES = {
  child_record: ["बच्चे का रिकॉर्ड", "Child record"],
  ward_snapshot: ["वार्ड रिकॉर्ड", "Ward records"],
  weight_count: ["दर्ज वजन", "Recorded weights"],
  thr_supply: ["पोषाहार रिकॉर्ड", "Ration records"],
  vaccine_illness: ["टीकाकरण और बीमारी", "Vaccination and illness records"],
  guideline_kb: ["गाइडबुक", "Guidebook"],
};

export default function PoochhiyeModal({ session, wardInfo, asof, readOnly = false, evaluatedChildren = [], detailsMap = {}, onOpenChild, onClose }) {
  const { lang, tr } = useLang();
  const [question, setQuestion] = useState("");
  const [voiceLanguage, setVoiceLanguage] = useState(lang);
  const [voiceError, setVoiceError] = useState("");
  const [audioError, setAudioError] = useState(null);
  const [playing, setPlaying] = useState(null);
  const [audio] = useState(() => createSpeechToggleController({
    onStateChange: setPlaying,
    onError: () => setAudioError("playback"),
    startTimeoutMs: 3500,
  }));
  const [snippets, setSnippets] = useState(guidelineKb);
  const [supplyReports, setSupplyReports] = useState([]);
  const [loading, setLoading] = useState(false);
  const [slow, setSlow] = useState(false);
  const [searchError, setSearchError] = useState(false);
  const [result, setResult] = useState(null);
  const request = useRef(null);
  const input = useRef(null);
  const wardId = session?.scope === "AWW" ? session.wardId : wardInfo?.ward_id || null;
  const rosterCount = evaluatedChildren.filter(({ child }) => child && !child.is_practice && !child.deleted_at
    && (!wardId || child.ward_id === wardId) && (!child.dob || child.dob <= asof)
    && (!child.enrolled_at || String(child.enrolled_at).slice(0, 10) <= asof)).length;
  const wardLabel = (lang === "hi" ? wardInfo?.name_hi || wardInfo?.name : wardInfo?.name || wardInfo?.name_hi) || wardId;
  const nameFor = (child) => tr(child.child_name_hi || child.child_name || "बच्चा", child.child_name || child.child_name_hi || "Child");

  const speech = useFieldSpeech(voiceLanguage, (transcript) => {
    setQuestion(transcript);
    setResult(null);
    setSearchError(false);
    input.current?.focus();
  }, () => setVoiceError(tr("आवाज़ समझ नहीं आई। फिर बोलें या सवाल लिखें।", "Speech wasn’t recognised. Try again or type your question.")));

  useEffect(() => {
    let active = true;
    globalThis.speechSynthesis?.getVoices();
    db.kb_snippets.toArray().then((rows) => {
      if (!active || !rows.length) return;
      const cached = new Map(rows.map((row) => [row.chunk_id || row.snippet_id, row]));
      setSnippets(guidelineKb.map((row) => ({ ...cached.get(row.chunk_id), ...row })));
    }).catch(() => {});
    db.supply_reports.toArray().then((rows) => {
      if (active) setSupplyReports(rows);
    }).catch(() => {});
    return () => {
      active = false;
      request.current?.abort();
      if (audio.getActiveId()) audio.stop();
    };
  }, [audio]);

  function stopAudio() {
    if (audio.getActiveId()) audio.stop();
    setAudioError(null);
  }

  async function submit(text = question, childId = null) {
    const q = text.trim();
    if (!q || request.current || speech.listening) return;
    stopAudio();
    const controller = new AbortController();
    request.current = controller;
    setQuestion(q);
    setLoading(true);
    setSlow(false);
    setSearchError(false);
    setResult(null);
    try {
      const response = await askPoochhiye({ question: q, session, wardId, asof, childId, readOnly, snippets,
        signal: controller.signal, onSlow: () => { if (!controller.signal.aborted) setSlow(true); },
        localContext: { evaluatedChildren, detailsMap, supplyReports } });
      if (!controller.signal.aborted) setResult(response);
    } catch {
      if (!controller.signal.aborted) setSearchError(true);
    } finally {
      request.current = null;
      if (!controller.signal.aborted) {
        setLoading(false);
        setSlow(false);
      }
    }
  }

  function toggleAnswerAudio(text) {
    setAudioError(null);
    if (audio.getActiveId()) {
      audio.stop();
      return;
    }
    const tts = globalThis.speechSynthesis;
    if (!tts || typeof globalThis.SpeechSynthesisUtterance !== "function") {
      setAudioError("unsupported");
      return;
    }
    const voice = selectLocalSpeechVoice(tts.getVoices(), `${lang}-IN`);
    if (!voice) {
      setAudioError("missing-voice");
      return;
    }
    audio.toggle("answer", text, { lang: voice.lang, voice, volume: 1 });
  }

  const answerText = result && tr(result.answer_hi, result.answer_en);
  const mode = result?.refused ? ["जवाब उपलब्ध नहीं", "Answer unavailable"] : MODES[result?.mode] || ["गाइडबुक का जवाब", "Guidebook answer"];
  const child = result?.ward_facts?.child_record;
  const matches = Array.isArray(result?.ward_facts?.child_matches)
    ? result.ward_facts.child_matches.filter((row) => typeof row?.child_id === "string") : [];
  const trace = Array.isArray(result?.trace) ? result.trace : [];
  const citations = Array.isArray(result?.citations) ? result.citations : [];
  const audioMessage = {
    unsupported: tr("इस ब्राउज़र में जवाब सुनाने की सुविधा उपलब्ध नहीं है।", "Read-aloud is unavailable in this browser."),
    "missing-voice": tr("जवाब सुनने के लिए डिवाइस की सेटिंग में हिंदी आवाज़ जोड़ें।", "Add an English speech voice in your device settings to listen."),
    playback: tr("आवाज़ शुरू नहीं हुई। डिवाइस का ऑडियो जाँचें और फिर सुनें।", "Playback did not start. Check your audio output and tap Listen again."),
  }[audioError];

  return (
    <div className="sheet-backdrop" role="dialog" aria-modal="true" aria-labelledby="poochhiye-title">
      <div className="sheet-panel stack" style={{ maxHeight: "90vh", overflowY: "auto" }}>
        <div className="row-between">
          <h2 id="poochhiye-title" className="inline-flex items-center gap-2"><BookOpen size={20} aria-hidden="true" />{tr("पूछिए", "Poochhiye")}</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label={tr("बंद करें", "Close")}><X size={20} aria-hidden="true" /></button>
        </div>
        {wardLabel && <p className="info-pill" style={{ alignSelf: "flex-start" }}>{wardLabel} · {tr(`${rosterCount} बच्चे`, `${rosterCount} children`)} · {asof}{readOnly && ` · ${tr("रीप्ले", "Replay")}`}</p>}
        <div className="pill-row" style={{ flexWrap: "wrap" }}>
          {([...((wardId && session) ? WARD_QUESTIONS : []), ...GUIDEBOOK_QUESTIONS]).map(([hi, en]) => (
            <button type="button" className="secondary-btn" key={en} disabled={loading || speech.listening}
              style={{ width: "auto" }} onClick={() => submit(hi)}>{tr(hi, en)}</button>
          ))}
        </div>
        {speech.available && (
          <label className="row-between">
            <span>{tr("बोलने की भाषा", "Voice language")}</span>
            <select className="plain-input" value={voiceLanguage} disabled={speech.listening} style={{ width: "auto" }}
              onChange={(event) => { setVoiceLanguage(event.target.value); setVoiceError(""); }}>
              <option value="hi">हिन्दी</option><option value="en">English</option>
            </select>
          </label>
        )}
        <form className="row-between" style={{ gap: "8px" }} onSubmit={(event) => { event.preventDefault(); submit(); }}>
          <input ref={input} type="text" className="plain-input" style={{ flex: 1, minWidth: 0 }} value={question} maxLength={500}
            aria-label={tr("सवाल", "Question")} readOnly={loading}
            onChange={(event) => { stopAudio(); setQuestion(event.target.value); setResult(null); setSearchError(false); }}
            placeholder={tr("अपना सवाल लिखें या बोलें", "Type or speak your question")} />
          {speech.available && <button type="button" className="secondary-btn" disabled={loading || speech.listening}
            style={{ width: "auto" }} onClick={() => { stopAudio(); setVoiceError(""); speech.start(); }} aria-label={tr("बोलकर पूछें", "Voice ask")}>
            <Mic size={18} aria-hidden="true" />
          </button>}
          <button type="submit" className="primary-btn" style={{ width: "auto" }} disabled={loading || speech.listening || !question.trim()}>
            <Send size={16} aria-hidden="true" /> {loading ? tr("खोज रहे हैं…", "Searching…") : tr("पूछें", "Ask")}
          </button>
        </form>
        {speech.listening && <small role="status">{tr("सुन रहे हैं…", "Listening…")}</small>}
        {loading && slow && <small role="status">{tr("सर्वर जाग रहा है, कृपया प्रतीक्षा करें…", "The server is waking up. Please wait…")}</small>}
        {voiceError && <p className="muted" role="status">{voiceError}</p>}
        {searchError && <p className="muted" role="alert">{tr("सवाल नहीं खोज पाए। दोबारा कोशिश करें।", "Could not look up the question. Try again.")}</p>}
        {result && (
          <div className="action-box stack" aria-live="polite">
            <div className="row-between">
              <strong className="inline-flex items-center gap-2">
                {result.refused && <AlertCircle size={16} aria-hidden="true" />}{tr(...mode)}
              </strong>
              {answerText && <button type="button" className="text-link-btn" aria-pressed={Boolean(playing)}
                disabled={speech.listening} onClick={() => toggleAnswerAudio(answerText)}>
                {playing ? <Square size={15} aria-hidden="true" /> : <Volume2 size={15} aria-hidden="true" />}
                {playing ? tr("आवाज़ रोकें", "Stop audio") : tr("सुनें", "Listen")}
              </button>}
            </div>
            <p className="reason-text">{answerText}</p>
            {result.local && !result.refused && result.mode !== "OFFLINE_KB" && (
              <small className="muted">{result.mode === "WARD_KB"
                ? tr("ऑफ़लाइन वार्ड रिकॉर्ड और गाइडबुक से जवाब", "Answer from offline ward records and the guidebook")
                : tr("ऑफ़लाइन वार्ड रिकॉर्ड से जवाब", "Answer from offline ward records")}</small>
            )}
            {audioMessage && <p className="muted" role="status">{audioMessage}</p>}
            {result.mode === "CLARIFY_WEIGHT" && result.suggested_question && (
              <button type="button" className="secondary-btn" onClick={() => submit(result.suggested_question)}>
                {tr("हाँ, किलो में गिनें", "Yes, count in kilograms")}
              </button>
            )}
            {matches.length > 0 && <div className="pill-row">{matches.map((match) => (
              <button type="button" className="secondary-btn" key={match.child_id}
                onClick={() => submit(nameFor(match), match.child_id)}>{nameFor(match)}</button>
            ))}</div>}
            {typeof child?.child_id === "string" && onOpenChild && <button type="button" className="secondary-btn" onClick={() => onOpenChild(child.child_id)}>
              {tr("बच्चे का रिकॉर्ड खोलें", "Open child record")}
            </button>}
            {Boolean(trace.length || citations.length) && (
              <details key={result.answer_hi}>
                <summary className="muted">{tr("स्रोत देखें", "View sources")}</summary>
                <div className="stack" style={{ marginTop: "8px" }}>
                  <div className="pill-row">{trace.map((entry) => SOURCES[entry?.tool] && <span className="info-pill" key={entry.tool}>{tr(...SOURCES[entry.tool])}</span>)}</div>
                  {citations.filter(Boolean).map((row) => <div key={row.chunk_id || row.snippet_id} className="muted">
                    <strong>{row.title_hi}</strong><div>{row.source}</div>
                  </div>)}
                </div>
              </details>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
