import { useState } from "react";
import { AlertCircle, Check, X } from "lucide-react";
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

  const highlightStyle = (fieldName) =>
    unclearSet.has(fieldName)
      ? { background: "#fef9c3", boxShadow: "inset 0 0 0 1.5px #ca8a04" }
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

        {unclearSet.size > 0 && (
          <div className="warning-box" style={{ display: "flex", gap: "8px", alignItems: "flex-start" }}>
            <AlertCircle size={18} style={{ flexShrink: 0, marginTop: "2px" }} aria-hidden="true" />
            <span style={{ fontSize: "14px", fontWeight: 600 }}>
              {tr(
                "पीले रंग वाले मान स्पष्ट नहीं मिले — कृपया जांचें या भरें।",
                "Highlighted fields were unclear — please verify or enter.",
              )}
            </span>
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

        <label className="checkbox-row">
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
