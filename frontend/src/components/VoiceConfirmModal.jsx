import { useState } from "react";
import { AlertCircle, Check, X } from "lucide-react";

export default function VoiceConfirmModal({
  transcript,
  extracted,
  muacEligible,
  onConfirm,
  onCancel,
}) {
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
          <h2 id="voice-confirm-title">बोलकर मिली जानकारी जांचें</h2>
          <button type="button" className="icon-btn" onClick={onCancel} aria-label="बंद करें">
            <X size={20} aria-hidden="true" />
          </button>
        </div>

        <div className="card" style={{ background: "var(--bg-warm)", boxShadow: "none" }}>
          <p className="muted">सुना गया:</p>
          <p className="reason-text" style={{ marginTop: "2px" }}>
            “{transcript}”
          </p>
        </div>

        {unclearSet.size > 0 && (
          <div className="warning-box" style={{ display: "flex", gap: "8px", alignItems: "flex-start" }}>
            <AlertCircle size={18} style={{ flexShrink: 0, marginTop: "2px" }} aria-hidden="true" />
            <span style={{ fontSize: "14px", fontWeight: 600 }}>
              पीले रंग वाले मान स्पष्ट नहीं मिले — कृपया जांचें या भरें।
            </span>
          </div>
        )}

        <label className="field">
          <span>वजन (किग्रा)</span>
          <div className="input-wrap">
            <input
              type="number"
              inputMode="decimal"
              step="0.1"
              value={weightKg}
              onChange={(e) => setWeightKg(e.target.value)}
              style={highlightStyle("weight_kg")}
            />
            <span className="input-unit">किग्रा</span>
          </div>
        </label>

        <label className="field">
          <span>लंबाई / ऊंचाई (सेमी)</span>
          <div className="input-wrap">
            <input
              type="number"
              inputMode="decimal"
              step="0.1"
              value={lenHtCm}
              onChange={(e) => setLenHtCm(e.target.value)}
              style={highlightStyle("len_ht_cm")}
            />
            <span className="input-unit">सेमी</span>
          </div>
        </label>

        {muacEligible && (
          <label className="field">
            <span>MUAC (सेमी)</span>
            <div className="input-wrap">
              <input
                type="number"
                inputMode="decimal"
                step="0.1"
                value={muacCm}
                onChange={(e) => setMuacCm(e.target.value)}
                style={highlightStyle("muac_cm")}
              />
              <span className="input-unit">सेमी</span>
            </div>
          </label>
        )}

        <label className="checkbox-row">
          <input
            type="checkbox"
            checked={oedema}
            onChange={(e) => setOedema(e.target.checked)}
          />
          <span>दोनों पैरों में सूजन है</span>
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
          <span>पुष्टि करें और फ़ॉर्म में भरें</span>
        </button>
      </div>
    </div>
  );
}
