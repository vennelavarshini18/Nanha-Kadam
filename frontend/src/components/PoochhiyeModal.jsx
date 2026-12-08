import { useEffect, useState } from "react";
import { AlertCircle, BookOpen, Mic, Send, Volume2, X } from "lucide-react";
import guidelineKb from "../../../content/guideline_kb.json" with { type: "json" };
import { db } from "../db/dexie.js";
import { useLang } from "../lib/i18n.js";
import { askPoochhiye } from "../lib/poochhiye.js";

const SAMPLE_QUESTIONS = [
  { hi: "6 महीने पर क्या खिलाएं?", en: "What to feed at 6 months?" },
  { hi: "दस्त में ORS और जिंक कैसे दें?", en: "How to give ORS and Zinc in diarrhoea?" },
  { hi: "MUAC कब और कैसे नापते हैं?", en: "When & how to measure MUAC?" },
  { hi: "NRC में बच्चे को कब भेजें?", en: "When to refer to NRC?" },
];

export default function PoochhiyeModal({ open, session = null, onClose }) {
  const { lang, tr } = useLang();
  const [question, setQuestion] = useState("");
  const [snippets, setSnippets] = useState(guidelineKb);
  const [listening, setListening] = useState(false);
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState(null);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    db.kb_snippets
      .toArray()
      .then((rows) => {
        if (!cancelled && Array.isArray(rows) && rows.length > 0) {
          setSnippets(rows);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [open]);

  if (!open) return null;

  async function handleSubmit(qOverride = null) {
    const qText = (qOverride ?? question).trim();
    if (!qText || loading) return;
    if (qOverride) setQuestion(qText);
    setLoading(true);
    try {
      const resp = await askPoochhiye({ question: qText, session, snippets });
      setResult(resp);
    } finally {
      setLoading(false);
    }
  }

  function handleMic() {
    const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRec) return;
    const rec = new SpeechRec();
    rec.lang = lang === "en" ? "en-IN" : "hi-IN";
    rec.interimResults = false;
    rec.maxAlternatives = 1;
    setListening(true);
    rec.onresult = (ev) => {
      const text = ev.results?.[0]?.[0]?.transcript || "";
      setListening(false);
      if (text) handleSubmit(text);
    };
    rec.onerror = () => setListening(false);
    rec.onend = () => setListening(false);
    rec.start();
  }

  function speakAnswer(text) {
    if (typeof window === "undefined" || !("speechSynthesis" in window) || !text) return;
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(text);
    utter.lang = lang === "en" && result.answer_en !== result.answer_hi ? "en-IN" : "hi-IN";
    utter.rate = 0.95;
    window.speechSynthesis.speak(utter);
  }

  const hasSpeechRec =
    typeof window !== "undefined" && Boolean(window.SpeechRecognition || window.webkitSpeechRecognition);
  const answerText = result && tr(result.answer_hi, result.answer_en);

  return (
    <div className="sheet-backdrop" role="dialog" aria-modal="true" aria-labelledby="poochhiye-title">
      <div className="sheet-panel stack" style={{ maxHeight: "90vh", overflowY: "auto" }}>
        <div className="row-between">
          <h2 id="poochhiye-title" style={{ display: "inline-flex", alignItems: "center", gap: "8px" }}>
            <BookOpen size={20} color="var(--brand-primary)" aria-hidden="true" />
            <span>{tr("पूछिए", "Poochhiye")}</span>
          </h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label={tr("बंद करें", "Close")}>
            <X size={20} aria-hidden="true" />
          </button>
        </div>

        <p className="muted">
          {tr(
            "पोषण के सवालों के लिए गाइडबुक उपलब्ध है। दूसरे सवालों के लिए ऑनलाइन AI जवाब दे सकता है।",
            "Ask about nutrition or get a general AI answer online.",
          )}
        </p>

        <div className="pill-row" style={{ gap: "6px", flexWrap: "wrap" }}>
          {SAMPLE_QUESTIONS.map((sq, i) => (
            <button
              key={i}
              type="button"
              className="secondary-btn"
              style={{ width: "auto", fontSize: "12px", padding: "6px 10px" }}
              onClick={() => handleSubmit(sq.hi)}
            >
              {tr(sq.hi, sq.en)}
            </button>
          ))}
        </div>

        <form
          className="row-between"
          style={{ gap: "8px" }}
          onSubmit={(e) => {
            e.preventDefault();
            handleSubmit();
          }}
        >
          <input
            type="text"
            className="plain-input"
            style={{ flex: 1 }}
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            placeholder={tr("अपना सवाल लिखें या बोलें...", "Type or speak your question...")}
          />
          {hasSpeechRec && (
            <button
              type="button"
              className="secondary-btn"
              onClick={handleMic}
              aria-label={tr("बोलकर पूछें", "Voice ask")}
              style={{ width: "auto", padding: "10px 12px" }}
            >
              <Mic size={18} color={listening ? "var(--tier-red)" : undefined} aria-hidden="true" />
            </button>
          )}
          <button
            type="submit"
            className="primary-btn"
            disabled={loading || !question.trim()}
            style={{ width: "auto", padding: "10px 16px", display: "inline-flex", alignItems: "center", gap: "6px" }}
          >
            <Send size={16} aria-hidden="true" />
            <span>{loading ? tr("खोज...", "...") : tr("पूछें", "Ask")}</span>
          </button>
        </form>

        {result && (
          <div
            className="action-box stack"
            style={{
              gap: "8px",
              borderColor: result.refused ? "var(--tier-yellow)" : "var(--brand-primary)",
              background: result.refused ? "#FDF6EC" : "var(--brand-tint)",
            }}
          >
            <div className="row-between">
              <strong style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}>
                {result.refused && <AlertCircle size={16} color="var(--tier-yellow)" aria-hidden="true" />}
                <span>
                  {result.refused
                    ? tr("जवाब उपलब्ध नहीं", "Answer unavailable")
                    : result.mode === "GENERAL_AI"
                      ? tr("सामान्य AI जवाब", "General AI Answer")
                      : tr("गाइडबुक का जवाब", "Guidebook Answer")}
                </span>
              </strong>
              <button
                type="button"
                className="text-link-btn"
                onClick={() => speakAnswer(answerText)}
                style={{ display: "inline-flex", alignItems: "center", gap: "4px" }}
              >
                <Volume2 size={15} aria-hidden="true" />
                <span>{tr("सुनें", "Speak")}</span>
              </button>
            </div>

            <p className="reason-text" style={{ fontSize: "15px" }}>
              {answerText}
            </p>

            {result.citations && result.citations.length > 0 && (
              <div className="stack" style={{ gap: "6px", borderTop: "1px solid var(--border-subtle)", paddingTop: "8px" }}>
                <strong style={{ fontSize: "12px" }}>{tr("स्रोत एवं संदर्भ:", "Citations:")}</strong>
                {result.citations.map((cit) => (
                  <div key={cit.chunk_id || cit.snippet_id} className="muted" style={{ fontSize: "12px" }}>
                    <strong>[{cit.chunk_id || cit.snippet_id}] {cit.title_hi}</strong>
                    <div>{cit.source}</div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
