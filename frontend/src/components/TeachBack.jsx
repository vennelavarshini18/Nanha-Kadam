import { useState } from "react";
import { useLang } from "../lib/i18n.js";
import { askFieldAssistant, useFieldSpeech } from "../lib/fieldAssist.js";

export default function TeachBack({ script, session }) {
  const { lang, tr } = useLang();
  const [open, setOpen] = useState(false);
  const [reply, setReply] = useState("");
  const [suggestion, setSuggestion] = useState(null);
  const [busy, setBusy] = useState(false);
  const [checked, setChecked] = useState(false);
  const [review, setReview] = useState(null);
  const [voiceError, setVoiceError] = useState(false);

  function changeReply(value) {
    setReply(value);
    setSuggestion(null);
    setChecked(false);
    setReview(null);
  }

  const speech = useFieldSpeech(lang, changeReply, () => setVoiceError(true));

  async function checkReply(event) {
    event.preventDefault();
    setBusy(true);
    setReview(null);
    try {
      const result = await askFieldAssistant("teach-back", { script_id: script.script_id, reply: reply.trim() }, session);
      setSuggestion(result.suggestion);
    } catch {
      setSuggestion(null);
    } finally {
      setChecked(true);
      setBusy(false);
    }
  }

  return (
    <div className="stack">
      <button type="button" className="secondary-btn" aria-expanded={open} onClick={() => setOpen(!open)}>
        {tr("समझ की जाँच", "Counselling Teach-Back")}
      </button>
      {open && <>
        <p>{tr("परिवार से कहें कि वे अपने शब्दों में मुख्य बात दोहराएँ।", "Ask the caregiver to explain the main takeaway in their own words.")}</p>
        <blockquote className="action-box">{script.key_takeaway_hi}</blockquote>
        <form className="stack" onSubmit={checkReply}>
          <label className="field">{tr("परिवार का जवाब", "Caregiver’s reply")}
            <textarea className="plain-input" maxLength={500} disabled={busy || speech.listening} value={reply}
              onChange={(e) => changeReply(e.target.value)} />
          </label>
          <div className="pill-row">
            {speech.available && <button type="button" className="secondary-btn" disabled={busy || speech.listening}
              onClick={() => { setVoiceError(false); speech.start(); }}>
              {speech.listening ? tr("सुन रहे हैं…", "Listening…") : tr("जवाब बोलें", "Speak reply")}
            </button>}
            <button className="primary-btn" disabled={busy || speech.listening || !reply.trim()}>
              {busy ? tr("जाँच रहे हैं…", "Checking…") : tr("पाठ से तुलना करें", "Compare with script")}
            </button>
          </div>
        </form>
        {voiceError && <p role="status">{tr("आवाज़ दर्ज नहीं हुई। जवाब लिखें।", "Voice capture failed. Type the reply instead.")}</p>}
        {checked && <div className="action-box stack" aria-live="polite">
          {suggestion?.result === "CLARIFY" && <>
            <strong>{tr("AI ने यह बात फिर समझाने का सुझाव दिया", "AI suggested revisiting this point")}</strong>
            <blockquote>{suggestion.script_quote}</blockquote>
          </>}
          {suggestion?.result === "COVERED" && <p>{tr("AI को मुख्य बातें जवाब में मिलीं।", "AI found the main points in the reply.")}</p>}
          {suggestion?.result === "UNCLEAR" && <p>{tr("जवाब स्पष्ट नहीं है। दोबारा पूछें।", "The reply was unclear. Ask the caregiver again.")}</p>}
          {!suggestion && <p>{tr("AI उपलब्ध नहीं है। ऊपर दिए गए पाठ से तुलना करें।", "AI is unavailable. Review the reply against the takeaway above.")}</p>}
          <small>{script.source_citation || script.source}</small>
          {review ? <strong>{review === "CLARIFIED" ? tr("फिर समझाया गया", "Clarified") : tr("समझ की पुष्टि", "Understanding confirmed")}</strong>
            : <div className="pill-row">
              <button type="button" className="secondary-btn" onClick={() => setReview("CLARIFIED")}>{tr("फिर समझाया", "Clarified with caregiver")}</button>
              <button type="button" className="secondary-btn" onClick={() => setReview("CONFIRMED")}>{tr("समझ की पुष्टि करें", "Confirm understanding")}</button>
            </div>}
        </div>}
      </>}
    </div>
  );
}
