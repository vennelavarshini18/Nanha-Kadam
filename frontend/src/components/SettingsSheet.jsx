import { useState } from "react";
import { ChevronDown, RefreshCw, Shield, UserCheck, X } from "lucide-react";
import { getAllFeatureFlags, setFeatureFlags } from "../lib/features.js";
import { useLang } from "../lib/i18n.js";
import { apiUrl, getAuthToken } from "../lib/syncClient.js";

const PREVIEW_FLAG_KEYS = [
  { key: "replay", hi: "महीना-2 रीप्ले (F13)", en: "Month-2 Replay (F13)" },
  { key: "poochhiye", hi: "पूछिए IYCF गाइडबुक (F18)", en: "Poochhiye Q&A (F18)" },
  { key: "kalman_growth", hi: "कालमन वृद्धि फ़िल्टर", en: "Kalman Growth Filter" },
  { key: "cluster_agent", hi: "क्लस्टर कोपायलट (F1)", en: "Cluster Copilot (F1)" },
];

export default function SettingsSheet({
  open,
  textSize,
  onChangeTextSize,
  highContrast,
  onToggleContrast,
  hasSession,
  session = null,
  loading,
  readOnly = false,
  demoMode = true,
  onToggleDemoMode = null,
  onDemoReset,
  onSwitchRole,
  onOpenAboutAi = null,
  onFeaturesChanged = null,
  onClose,
}) {
  const { lang, setLang, t, tr } = useLang();
  const [flagVersion, setFlagVersion] = useState(0);
  const [currentPin, setCurrentPin] = useState("");
  const [newPin, setNewPin] = useState("");
  const [pinMsg, setPinMsg] = useState("");
  const [savingPin, setSavingPin] = useState(false);
  if (!open) return null;

  const flags = getAllFeatureFlags();
  const activeFlagCount =
    PREVIEW_FLAG_KEYS.filter((item) => Boolean(flags[item.key])).length +
    (onToggleDemoMode && demoMode ? 1 : 0);

  function togglePart3Flag(key) {
    setFeatureFlags({ [key]: !flags[key] });
    setFlagVersion((v) => v + 1);
    onFeaturesChanged?.();
  }

  async function handleChangePin(e) {
    e.preventDefault();
    const cleaned = newPin.trim();
    if (!/^\d{4,6}$/.test(cleaned)) {
      setPinMsg(tr("पिन 4–6 अंकों का होना चाहिए।", "PIN must be 4–6 digits."));
      return;
    }
    if (!navigator.onLine) {
      setPinMsg(tr("पिन बदलने के लिए इंटरनेट से जुड़ें।", "Connect to the internet to change your PIN."));
      return;
    }
    setSavingPin(true);
    try {
      const token = await getAuthToken(session);
      const response = await fetch(apiUrl("/api/v1/auth/pin"), {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ current_pin: currentPin.trim(), new_pin: cleaned }),
      });
      if (response.status === 400) {
        setPinMsg(tr("वर्तमान पिन गलत है।", "Incorrect current PIN."));
        return;
      }
      if (!response.ok) throw new Error("PIN update failed");
      setCurrentPin("");
      setNewPin("");
      setPinMsg(tr("लॉगिन पिन बदल गया।", "Login PIN updated."));
    } catch {
      setPinMsg(tr("पिन बदल नहीं सका। फिर से लॉगिन करके कोशिश करें।", "Could not change your PIN. Sign in and try again."));
    } finally {
      setSavingPin(false);
    }
  }

  return (
    <div className="sheet-backdrop items-center" role="dialog" aria-modal="true" aria-labelledby="settings-title">
      <div className="max-h-[85vh] w-full max-w-md flex flex-col overflow-hidden rounded-3xl bg-[#FDF8F3] border border-[#E8DDD5] shadow-2xl text-[#2B2129]">
        {/* Sticky Header */}
        <div className="shrink-0 border-b border-[#E8DDD5] px-6 py-4 flex items-center justify-between bg-[#FDF8F3]">
          <h2 id="settings-title" className="text-lg font-bold m-0 text-[#2B2129]">
            {t("settingsTitle")}
          </h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label={t("close")}>
            <X size={20} aria-hidden="true" />
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 overflow-y-auto px-6 py-4 space-y-5">
          <div className="space-y-2">
            <strong className="block text-sm text-[#2B2129]">{t("textSizeLabel")}</strong>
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

          <div className="space-y-2">
            <strong className="block text-sm text-[#2B2129]">{t("languageLabel")}</strong>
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
            <div className="space-y-3 pt-1">
              <details
                className="rounded-2xl bg-white border border-[#E8DDD5] px-4 py-3 group"
                data-flag-v={flagVersion}
              >
                <summary className="list-none flex items-center justify-between gap-2 cursor-pointer text-sm font-bold text-[#2B2129]">
                  <span className="inline-flex items-center gap-2">
                    <Shield size={16} className="text-[#5E3A73]" aria-hidden="true" />
                    <span>{tr("प्रीव्यू फ़ीचर (Part 2/3)", "Preview Flags (Part 2/3)")}</span>
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="px-2 py-0.5 rounded-full text-xs font-bold bg-[#F3E8FA] text-[#5E3A73]">
                      {activeFlagCount} {tr("सक्रिय", "active")}
                    </span>
                    <ChevronDown size={16} className="text-[#6E626A] transition-transform group-open:rotate-180" aria-hidden="true" />
                  </span>
                </summary>
                <div className="mt-3 pt-3 border-t border-[#E8DDD5] space-y-1.5">
                  {PREVIEW_FLAG_KEYS.map((item) => (
                    <label key={item.key} className="checkbox-row text-xs min-h-[38px]">
                      <input
                        type="checkbox"
                        checked={Boolean(flags[item.key])}
                        onChange={() => togglePart3Flag(item.key)}
                      />
                      <span>{tr(item.hi, item.en)}</span>
                    </label>
                  ))}
                  {onToggleDemoMode && (
                    <label className="checkbox-row text-xs min-h-[38px]">
                      <input
                        type="checkbox"
                        checked={Boolean(demoMode)}
                        onChange={(e) => onToggleDemoMode(e.target.checked)}
                      />
                      <span>{tr("डेमो रीप्ले बटन दिखाएँ", "Show Demo Replay control")}</span>
                    </label>
                  )}
                </div>
              </details>

              {session && !session.demoMode && (
                <form onSubmit={handleChangePin} className="flex items-center gap-2 flex-wrap">
                  <input
                    type="password"
                    className="plain-input"
                    autoComplete="current-password"
                    aria-label={tr("वर्तमान पिन", "Current PIN")}
                    placeholder={tr("वर्तमान पिन", "Current PIN")}
                    value={currentPin}
                    onChange={(e) => setCurrentPin(e.target.value)}
                    required
                  />
                  <input
                    type="password"
                    inputMode="numeric"
                    className="plain-input"
                    autoComplete="new-password"
                    aria-label={tr("नया पिन", "New PIN")}
                    style={{ flex: 1, minWidth: "130px" }}
                    value={newPin}
                    onChange={(e) => {
                      setNewPin(e.target.value);
                      setPinMsg("");
                    }}
                    placeholder={tr("नया लॉगिन पिन (4-6 अंक)", "New PIN (4-6 digits)")}
                    required
                  />
                  <button type="submit" className="secondary-btn" style={{ width: "auto" }} disabled={savingPin}>
                    {tr("पिन बदलें", "Change PIN")}
                  </button>
                  {pinMsg && (
                    <span className="muted w-full text-xs">
                      {pinMsg}
                    </span>
                  )}
                </form>
              )}

              {onDemoReset && (
                <button
                  type="button"
                  className="secondary-btn row-between w-full"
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
              )}

              <button
                type="button"
                className="secondary-btn row-between w-full"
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

          {onOpenAboutAi && (
            <div>
              <button
                type="button"
                className="secondary-btn row-between w-full"
                onClick={() => {
                  onClose();
                  onOpenAboutAi();
                }}
              >
                <span>{tr("AI पारदर्शिता और मॉडल कार्ड (/about/ai)", "AI Transparency & Model Card (/about/ai)")}</span>
                <Shield size={18} aria-hidden="true" />
              </button>
            </div>
          )}

          <p className="muted text-center text-xs pb-1">
            {t("prototypeNotice")}
          </p>
        </div>

        {/* Sticky Footer */}
        <div className="shrink-0 border-t border-[#E8DDD5] px-6 py-4 bg-[#FDF8F3]">
          <button
            type="button"
            className="w-full min-h-[48px] rounded-[14px] bg-[#5E3A73] hover:bg-[#4A2C5C] text-white font-bold text-base transition cursor-pointer"
            onClick={onClose}
          >
            {t("close")}
          </button>
        </div>
      </div>
    </div>
  );
}
