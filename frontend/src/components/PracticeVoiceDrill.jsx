import { useEffect, useRef, useState } from "react";
import { useLang } from "../lib/i18n.js";
import { checkPracticeTranscript } from "../lib/abhyasCoach.js";

export default function PracticeVoiceDrill() {
  const { tr } = useLang();
  const [transcript, setTranscript] = useState("");
  const [result, setResult] = useState(null);
  const [listening, setListening] = useState(false);
  const recognitionRef = useRef(null);
  useEffect(() => () => {
    const recognition = recognitionRef.current;
    if (recognition) {
      recognition.onresult = recognition.onend = recognition.onerror = null;
      recognition.abort();
    }
  }, []);

  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  function start() {
    if (!SpeechRecognition || listening) return;
    const recognition = new SpeechRecognition();
    recognition.lang = "hi-IN";
    recognition.onresult = (event) => {
      const value = event.results[0][0].transcript;
      setTranscript(value);
      setResult(checkPracticeTranscript(value));
    };
    recognition.onend = recognition.onerror = () => setListening(false);
    recognitionRef.current = recognition;
    try {
      recognition.start();
      setListening(true);
    } catch {
      setListening(false);
    }
  }

  return (
    <details className="card abhyas-voice">
      <summary>{tr("तीन मिनट का आवाज़ अभ्यास", "Three-minute voice practice")}</summary>
      <label className="stack">
        {tr("काल्पनिक माप बोलें या लिखें", "Speak or type a mock measurement")}
        <textarea
          className="plain-input"
          value={transcript}
          placeholder="वज़न 7.4 किलो, लंबाई 71 सेंटीमीटर, MUAC 13 सेंटीमीटर"
          onChange={(event) => { setTranscript(event.target.value); setResult(null); }}
        />
      </label>
      <div className="row-between">
        {SpeechRecognition && <button type="button" className="secondary-btn" onClick={start} disabled={listening}>
          {listening ? tr("सुन रहे हैं…", "Listening…") : tr("बोलें", "Speak")}
        </button>}
        <button type="button" className="secondary-btn" disabled={!transcript.trim()} onClick={() => setResult(checkPracticeTranscript(transcript))}>
          {tr("माप जाँचें", "Check fields")}
        </button>
      </div>
      {result && (
        <ul aria-live="polite">
          {[
            ["weight_kg", tr("वज़न", "Weight"), "kg"],
            ["len_ht_cm", tr("लंबाई / ऊँचाई", "Length / height"), "cm"],
            ["muac_cm", "MUAC", "cm"],
          ].map(([key, label, unit]) => (
            <li key={key}>{label} · {result.unclear_fields.includes(key)
              ? tr("अस्पष्ट या अनुपलब्ध", "Unclear or missing")
              : `${result.fields[key]} ${unit}`}</li>
          ))}
        </ul>
      )}
    </details>
  );
}
