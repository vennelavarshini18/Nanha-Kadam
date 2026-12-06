import { RefreshCw, UserCheck, X } from "lucide-react";
import { useLang } from "../lib/i18n.js";

export default function SettingsSheet({
  open,
  textSize,
  onChangeTextSize,
  highContrast,
  onToggleContrast,
  hasSession,
  loading,
  onDemoReset,
  onSwitchRole,
  onClose,
}) {
  const { lang, setLang, t } = useLang();
  if (!open) return null;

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
            <button
              type="button"
              className="secondary-btn row-between"
              onClick={() => {
                onClose();
                onDemoReset();
              }}
              disabled={loading}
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
