import { useEffect, useState } from "react";
import { AlertCircle, Check, Volume2, X } from "lucide-react";
import { useLang } from "../lib/i18n.js";

export default function VoiceConfirmModal({
  transcript,
  extracted,
  muacEligible,
  onConfirm,
  onCancel,
}) {
  const { tr } = useLang();
  const [weightKg, setWeightKg] = useState(
    extracted?.weight_kg != null ? String(extracted.weight_kg) : "",
  );
  const [lenHtCm, setLenHtCm] = useState(
    extracted?.len_ht_cm != null ? String(extracted.len_ht_cm) : "",
  );
  const [muacCm, setMuacCm] = useState(
    muacEligible && extracted?.muac_cm != null ? String(extracted.muac_cm) : "",
  );
  const [oedema, setOedema] = useState(Boolean(extracted?.oedema));

  const unclearSet = new Set(extracted?.unclear_fields || []);
  const clarificationText = extracted?.clarification_hi || "";

  function speakClarification(text) {
    if (typeof window === "undefined" || !("speechSynthesis" in window) || !text) return;
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(text);
    utter.lang = "hi-IN";
    utter.rate = 0.95;
    window.speechSynthesis.speak(utter);
  }

  useEffect(() => {
    if (clarificationText) {
      speakClarification(clarificationText);
    }
    return () => {
      if (typeof window !== "undefined" && "speechSynthesis" in window) {
        window.speechSynthesis.cancel();
      }
    };
  }, [clarificationText]);

  const highlightStyle = (fieldName) =>
    unclearSet.has(fieldName)
      ? { background: "#EFE3D6", boxShadow: "inset 0 0 0 1.5px #B88655" }
      : undefined;

  return (
    <div className="sheet-backdrop" role="dialog" aria-modal="true" aria-labelledby="voice-confirm-title">
      <div className="sheet-panel stack">
        <div className="row-between">
          <h2 id="voice-confirm-title">{tr("बोलकर मिली जानकारी जांचें", "Verify Voice-Extracted Values")}</h2>
          <button type="button" className="icon-btn" onClick={onCancel} aria-label={tr("बंद करें", "Close")}>
            <X size={20} aria-hidden="true" />
          </button>
        </div>

        <div className="card" style={{ background: "var(--bg-warm)", boxShadow: "none" }}>
          <p className="muted">{tr("सुना गया:", "Heard:")}</p>
          <p className="reason-text" style={{ marginTop: "2px" }}>
            “{transcript}”
          </p>
        </div>

        {(unclearSet.size > 0 || clarificationText) && (
          <div className="warning-box stack" style={{ gap: "6px" }}>
            <div style={{ display: "flex", gap: "8px", alignItems: "flex-start" }}>
              <AlertCircle size={18} style={{ flexShrink: 0, marginTop: "2px" }} aria-hidden="true" />
              <span style={{ fontSize: "14px", fontWeight: 600 }}>
                {clarificationText ||
                  tr(
                    "पीले रंग वाले मान स्पष्ट नहीं मिले — कृपया जांचें या भरें।",
                    "Highlighted fields were unclear — please verify or enter.",
                  )}
              </span>
            </div>
            {clarificationText && (
              <button
                type="button"
                className="text-link-btn"
                style={{ alignSelf: "flex-start", paddingLeft: 0, display: "inline-flex", alignItems: "center", gap: "4px" }}
                onClick={() => speakClarification(clarificationText)}
              >
                <Volume2 size={14} aria-hidden="true" />
                <span>{tr("दोबारा सुनें (TTS)", "Replay Prompt")}</span>
              </button>
            )}
          </div>
        )}

        <label className="field">
          <span>{tr("वजन (किग्रा)", "Weight (kg)")}</span>
          <div className="input-wrap">
            <input
              type="number"
              inputMode="decimal"
              step="0.1"
              value={weightKg}
              onChange={(e) => setWeightKg(e.target.value)}
              style={highlightStyle("weight_kg")}
            />
            <span className="input-unit">{tr("किग्रा", "kg")}</span>
          </div>
        </label>

        <label className="field">
          <span>{tr("लंबाई / ऊंचाई (सेमी)", "Length / Height (cm)")}</span>
          <div className="input-wrap">
            <input
              type="number"
              inputMode="decimal"
              step="0.1"
              value={lenHtCm}
              onChange={(e) => setLenHtCm(e.target.value)}
              style={highlightStyle("len_ht_cm")}
            />
            <span className="input-unit">{tr("सेमी", "cm")}</span>
          </div>
        </label>

        {muacEligible && (
          <label className="field">
            <span>{tr("MUAC (सेमी)", "MUAC (cm)")}</span>
            <div className="input-wrap">
              <input
                type="number"
                inputMode="decimal"
                step="0.1"
                value={muacCm}
                onChange={(e) => setMuacCm(e.target.value)}
                style={highlightStyle("muac_cm")}
              />
              <span className="input-unit">{tr("सेमी", "cm")}</span>
            </div>
          </label>
        )}

        <label className="checkbox-row" style={highlightStyle("oedema")}>
          <input
            type="checkbox"
            checked={oedema}
            onChange={(e) => setOedema(e.target.checked)}
          />
          <span>{tr("दोनों पैरों में सूजन है", "Bilateral pitting oedema present")}</span>
        </label>

        <button
          type="button"
          className="primary-btn"
          style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: "8px" }}
          onClick={() =>
            onConfirm({
              weightKg,
              lenHtCm,
              muacCm,
              oedema,
            })
          }
        >
          <Check size={18} aria-hidden="true" />
          <span>{tr("पुष्टि करें और फ़ॉर्म में भरें", "Confirm & Fill Form")}</span>
        </button>
      </div>
    </div>
  );
}
