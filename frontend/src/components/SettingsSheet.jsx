import { useState } from "react";
import { RefreshCw, Shield, UserCheck, X } from "lucide-react";
import { getAllFeatureFlags, setFeatureFlags } from "../lib/features.js";
import { useLang } from "../lib/i18n.js";

export default function SettingsSheet({
  open,
  textSize,
  onChangeTextSize,
  highContrast,
  onToggleContrast,
  hasSession,
  userId = null,
  loading,
  readOnly = false,
  demoMode = true,
  onToggleDemoMode = null,
  onDemoReset,
  onSwitchRole,
  onFeaturesChanged = null,
  onClose,
}) {
  const { lang, setLang, t, tr } = useLang();
  const [flagVersion, setFlagVersion] = useState(0);
  const [newPin, setNewPin] = useState("");
  const [pinMsg, setPinMsg] = useState("");
  if (!open) return null;

  const flags = getAllFeatureFlags();

  function togglePart3Flag(key) {
    setFeatureFlags({ [key]: !flags[key] });
    setFlagVersion((v) => v + 1);
    onFeaturesChanged?.();
  }

  function handleSaveLocalPin(e) {
    e.preventDefault();
    const cleaned = newPin.trim();
    if (!/^\d{4,6}$/.test(cleaned)) {
      setPinMsg(tr("पिन 4–6 अंकों का होना चाहिए।", "PIN must be 4–6 digits."));
      return;
    }
    try {
      const uid = userId || window.localStorage.getItem("nk_user_id") || "usr_aww_3";
      const raw = window.localStorage.getItem("nk_local_pins");
      const pins = raw ? JSON.parse(raw) : {};
      pins[uid] = cleaned;
      window.localStorage.setItem("nk_local_pins", JSON.stringify(pins));
      setNewPin("");
      setPinMsg(tr("✓ ऑफ़लाइन लॉगिन पिन अपडेट हो गया", "✓ Offline login PIN updated"));
    } catch {
      setPinMsg(tr("पिन सहेजने में समस्या आई।", "Could not save PIN."));
    }
  }

  return (
    <div className="sheet-backdrop" role="dialog" aria-modal="true" aria-labelledby="settings-title">
      <div className="sheet-panel stack">
        <div className="row-between">
          <h2 id="settings-title">{t("settingsTitle")}</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label={t("close")}>
            <X size={20} aria-hidden="true" />
          </button>
        </div>

        <div className="stack">
          <strong>{t("textSizeLabel")}</strong>
          <div className="size-toggle-row" role="group" aria-label={t("textSizeLabel")}>
            {[
              { id: "sm", label: "A-" },
              { id: "md", label: "A" },
              { id: "lg", label: "A+" },
            ].map((opt) => (
              <button
                key={opt.id}
                type="button"
                className={`seg-btn ${textSize === opt.id ? "active" : ""}`}
                onClick={() => onChangeTextSize(opt.id)}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <label className="checkbox-row">
          <input
            type="checkbox"
            checked={highContrast}
            onChange={(e) => onToggleContrast(e.target.checked)}
          />
          <span>{t("highContrastLabel")}</span>
        </label>

        <div className="stack">
          <strong>{t("languageLabel")}</strong>
          <div className="pill-row">
            <button
              type="button"
              className={`seg-btn ${lang === "hi" ? "active" : ""}`}
              style={{ padding: "8px 14px" }}
              onClick={() => setLang("hi")}
            >
              {t("languageHi")}
            </button>
            <button
              type="button"
              className={`seg-btn ${lang === "en" ? "active" : ""}`}
              style={{ padding: "8px 14px" }}
              onClick={() => setLang("en")}
            >
              {t("languageEn")}
            </button>
          </div>
        </div>

        {hasSession && (
          <div className="stack" style={{ marginTop: "4px" }}>
            <div className="action-box stack" style={{ gap: "6px" }} data-flag-v={flagVersion}>
              <strong style={{ fontSize: "13px", display: "inline-flex", alignItems: "center", gap: "6px" }}>
                <Shield size={15} aria-hidden="true" />
                <span>{tr("डेमो / AI प्रीव्यू फ़ीचर", "Preview Flags (Part 2/3)")}</span>
              </strong>
              {[
                { key: "replay", label: tr("महीना-2 रीप्ले (F13)", "Month-2 Replay (F13)") },
                { key: "poochhiye", label: tr("पूछिए IYCF गाइडबुक (F18)", "Poochhiye Q&A (F18)") },
                { key: "kalman_growth", label: tr("कालमन वृद्धि फ़िल्टर", "Kalman Growth Filter") },
                { key: "cluster_agent", label: tr("क्लस्टर कोपायलट (F1)", "Cluster Copilot (F1)") },
                { key: "muac_band", label: tr("MUAC रंग पट्टी (F17)", "MUAC Colour Band (F17)") },
                { key: "whatif", label: tr("क्या-होगा सिम्युलेटर (F14)", "What-If Simulator (F14)") },
                { key: "foods", label: tr("स्थानीय भोजन सुझाव (F15)", "Local Food Advice (F15)") },
                { key: "route", label: tr("गृह भ्रमण मार्ग (F16)", "Home-Visit Route (F16)") },
              ].map((item) => (
                <label key={item.key} className="checkbox-row" style={{ fontSize: "13px" }}>
                  <input
                    type="checkbox"
                    checked={Boolean(flags[item.key])}
                    onChange={() => togglePart3Flag(item.key)}
                  />
                  <span>{item.label}</span>
                </label>
              ))}
              {onToggleDemoMode && (
                <label className="checkbox-row" style={{ fontSize: "13px" }}>
                  <input
                    type="checkbox"
                    checked={Boolean(demoMode)}
                    onChange={(e) => onToggleDemoMode(e.target.checked)}
                  />
                  <span>{tr("डेमो रीप्ले बटन दिखाएँ", "Show Demo Replay control")}</span>
                </label>
              )}
            </div>

            <form onSubmit={handleSaveLocalPin} className="row-between" style={{ gap: "6px", flexWrap: "wrap" }}>
              <input
                type="password"
                inputMode="numeric"
                className="plain-input"
                style={{ flex: 1, minWidth: "120px" }}
                value={newPin}
                onChange={(e) => {
                  setNewPin(e.target.value);
                  setPinMsg("");
                }}
                placeholder={tr("नया लॉगिन पिन (4-6 अंक)", "New PIN (4-6 digits)")}
              />
              <button type="submit" className="secondary-btn" style={{ width: "auto" }}>
                {tr("पिन बदलें", "Change PIN")}
              </button>
              {pinMsg && (
                <span className="muted" style={{ width: "100%", fontSize: "12px" }}>
                  {pinMsg}
                </span>
              )}
            </form>

            <button
              type="button"
              className="secondary-btn row-between"
              onClick={() => {
                onClose();
                onDemoReset();
              }}
              disabled={loading || readOnly}
              title={readOnly ? tr("रीप्ले में बंद", "Disabled in replay mode") : undefined}
            >
              <span>{t("demoReset")}</span>
              <RefreshCw size={18} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="secondary-btn row-between"
              onClick={() => {
                onClose();
                onSwitchRole();
              }}
            >
              <span>{t("switchRole")}</span>
              <UserCheck size={18} aria-hidden="true" />
            </button>
          </div>
        )}

        <p className="muted" style={{ textAlign: "center", marginTop: "6px" }}>
          {t("prototypeNotice")}
        </p>

        <button type="button" className="primary-btn" onClick={onClose}>
          {t("close")}
        </button>
      </div>
    </div>
  );
}
