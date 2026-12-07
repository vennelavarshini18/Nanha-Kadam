import { useState } from "react";
import { Check, Eye, EyeOff } from "lucide-react";
import { useLang } from "../lib/i18n.js";
import { apiUrl } from "../lib/syncClient.js";

const WARDS = [
  { ward_id: "ward_1", label_hi: "वार्ड 1 (AWC_SG_01)", label_en: "Ward 1 (AWC_SG_01)", defaultUser: "usr_aww_1" },
  { ward_id: "ward_2", label_hi: "वार्ड 2 (AWC_SG_02)", label_en: "Ward 2 (AWC_SG_02)", defaultUser: "usr_aww_2" },
  { ward_id: "ward_3", label_hi: "वार्ड 3 (AWC_SG_03)", label_en: "Ward 3 (AWC_SG_03)", defaultUser: "usr_aww_3" },
  { ward_id: "ward_4", label_hi: "वार्ड 4 (AWC_SG_04)", label_en: "Ward 4 (AWC_SG_04)", defaultUser: "usr_aww_4" },
  { ward_id: "ward_5", label_hi: "वार्ड 5 (AWC_SG_05)", label_en: "Ward 5 (AWC_SG_05)", defaultUser: "usr_aww_5" },
];

function getLocalPins() {
  try {
    return JSON.parse(window.localStorage.getItem("nk_local_pins") || "{}");
  } catch {
    return {};
  }
}

export default function LoginView({ onLogin, loading, onOpenOverview }) {
  const { lang, tr } = useLang();
  const [role, setRole] = useState("AWW");
  const [wardId, setWardId] = useState("ward_3");
  const [userId, setUserId] = useState("usr_aww_3");
  const [pin, setPin] = useState("");
  const [showPin, setShowPin] = useState(false);
  const [authError, setAuthError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  function handleRoleChange(nextRole) {
    setRole(nextRole);
    setAuthError("");
    if (nextRole === "MUKHYA_SEVIKA") {
      setUserId("usr_sup_01");
    } else {
      const w = WARDS.find((x) => x.ward_id === wardId) || WARDS[2];
      setUserId(w.defaultUser);
    }
  }

  function handleWardChange(nextWard) {
    setWardId(nextWard);
    setAuthError("");
    const w = WARDS.find((x) => x.ward_id === nextWard);
    if (w) setUserId(w.defaultUser);
  }

  async function handleSubmit(e) {
    e.preventDefault();
    setAuthError("");

    const trimmedUser = userId.trim();
    const trimmedPin = pin.trim();
    if (!trimmedUser || trimmedPin.length < 4) {
      setAuthError(
        tr(
          "कृपया सही यूज़र आईडी और कम से कम 4 अंकों का पिन दर्ज करें।",
          "Please enter a valid User ID and at least a 4-digit PIN.",
        ),
      );
      return;
    }

    setSubmitting(true);
    try {
      const resp = await fetch(apiUrl("/api/v1/auth/login"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ user_id: trimmedUser, pin: trimmedPin }),
      });

      if (resp.status === 401 || resp.status === 422) {
        setAuthError(
          tr("गलत यूज़र आईडी या पिन। कृपया दोबारा जांचें।", "Incorrect User ID or PIN. Please check again."),
        );
        return;
      }

      if (resp.ok) {
        const data = await resp.json();
        try {
          window.localStorage.setItem("nk_token", data.access_token);
          window.localStorage.setItem("nk_user_id", trimmedUser);
          const pins = getLocalPins();
          pins[trimmedUser] = trimmedPin;
          window.localStorage.setItem("nk_local_pins", JSON.stringify(pins));
        } catch {
          // Ignore storage errors
        }
        await onLogin({
          scope: data.role || role,
          wardId: (data.role || role) === "AWW" ? data.ward_id || wardId : null,
          userId: trimmedUser,
          token: data.access_token,
        });
        return;
      }
      throw new Error("Server error");
    } catch {
      // Offline fallback: verify against locally stored credentials or demo PINs
      const localPins = getLocalPins();
      const customPin = localPins[trimmedUser];
      const allowedDemoPins = customPin ? [customPin] : ["1234", "0000", "2026"];
      if (!allowedDemoPins.includes(trimmedPin)) {
        setAuthError(
          tr("ऑफ़लाइन जांच: गलत यूज़र आईडी या पिन।", "Offline check: Incorrect User ID or PIN."),
        );
        return;
      }
      await onLogin({
        scope: role,
        wardId: role === "AWW" ? wardId : null,
        userId: trimmedUser,
      });
    } finally {
      setSubmitting(false);
    }
  }

  const busy = loading || submitting;

  return (
    <section className="nk-login-bento" aria-labelledby="login-heading">
      {/* Left / Top Plum Bento Panel with Illustrated Role Cards */}
      <div className="nk-login-hero">
        <div className="nk-login-greeting">
          <span className="nk-login-tag">
            {tr("मिशन पोषण 2.0 · ICDS", "Mission Poshan 2.0 · ICDS")}
          </span>
          <h2 id="login-heading">
            {tr("नमस्कार — अपनी भूमिका चुनें और लॉगिन करें", "Namaskar — Choose Your Role & Sign In")}
          </h2>
          <p>
            {tr(
              "आगे बढ़ने के लिए अपनी कार्य भूमिका चुनें",
              "Select your field or sector role below to continue",
            )}
          </p>
        </div>

        <div className="nk-login-roles" role="radiogroup" aria-label={tr("भूमिका", "Role")}>
          <button
            type="button"
            className={`nk-role-bento ${role === "AWW" ? "active" : ""}`}
            onClick={() => handleRoleChange("AWW")}
            disabled={busy}
            aria-checked={role === "AWW"}
            role="radio"
          >
            {role === "AWW" && (
              <span className="nk-role-check" aria-hidden="true">
                <Check size={14} strokeWidth={3} />
              </span>
            )}
            <div className="nk-role-copy">
              <strong>{tr("आंगनवाड़ी कार्यकर्ता (AWW)", "Anganwadi Worker (AWW)")}</strong>
              <span>{tr("अपने केंद्र के बच्चों की सूची और गृह भेंट", "Centre roll-call, home visits & growth tracking")}</span>
            </div>
            <span
              className={`nk-corner-petal ${role === "AWW" ? "" : "nk-corner-petal-plum"}`}
              aria-hidden="true"
            />
            <img src="/illustrations/aww-login.png" alt="" className="nk-corner-img" />
          </button>

          <button
            type="button"
            className={`nk-role-bento ${role === "MUKHYA_SEVIKA" ? "active" : ""}`}
            onClick={() => handleRoleChange("MUKHYA_SEVIKA")}
            disabled={busy}
            aria-checked={role === "MUKHYA_SEVIKA"}
            role="radio"
          >
            {role === "MUKHYA_SEVIKA" && (
              <span className="nk-role-check" aria-hidden="true">
                <Check size={14} strokeWidth={3} />
              </span>
            )}
            <div className="nk-role-copy">
              <strong>{tr("मुख्य सेविका (Supervisor)", "Mukhya Sevika (Supervisor)")}</strong>
              <span>{tr("सभी 5 वार्डों का सेक्टर डैशबोर्ड", "Sector dashboard across all 5 wards")}</span>
            </div>
            <span
              className={`nk-corner-petal ${role === "MUKHYA_SEVIKA" ? "" : "nk-corner-petal-plum"}`}
              aria-hidden="true"
            />
            <img src="/illustrations/mukhya-sevika-login.png" alt="" className="nk-corner-img" />
          </button>
        </div>
      </div>

      {/* Right / Bottom Crisp Warm White Credentials Form */}
      <div className="nk-login-form-panel">
        <div className="nk-login-form-head">
          <h3>
            {role === "AWW"
              ? tr("आंगनवाड़ी लॉगिन", "Anganwadi Worker Login")
              : tr("मुख्य सेविका लॉगिन", "Mukhya Sevika Login")}
          </h3>
          <p>
            {tr(
              "अपने केंद्र या सेक्टर की आईडी और पिन दर्ज करें",
              "Enter your assigned User ID and 4+ digit PIN",
            )}
          </p>
        </div>

        <form onSubmit={handleSubmit} className="stack">
          {role === "AWW" && (
            <label className="field">
              <span>{tr("आंगनवाड़ी केंद्र / वार्ड चुनें:", "Select Anganwadi Centre / Ward:")}</span>
              <select
                value={wardId}
                onChange={(e) => handleWardChange(e.target.value)}
                disabled={busy}
              >
                {WARDS.map((w) => (
                  <option key={w.ward_id} value={w.ward_id}>
                    {lang === "en" ? w.label_en : w.label_hi}
                  </option>
                ))}
              </select>
            </label>
          )}

          <label className="field">
            <span>{tr("यूज़र आईडी (User ID):", "User ID:")}</span>
            <input
              type="text"
              className="plain-input"
              value={userId}
              onChange={(e) => setUserId(e.target.value)}
              placeholder={role === "AWW" ? "usr_aww_3" : "usr_sup_01"}
              disabled={busy}
              required
            />
          </label>

          <label className="field">
            <span>{tr("पिन / पासवर्ड (PIN):", "PIN / Password:")}</span>
            <div className="nk-pin-wrap">
              <input
                type={showPin ? "text" : "password"}
                className="plain-input"
                value={pin}
                onChange={(e) => setPin(e.target.value)}
                placeholder={tr("4+ अंकों का पिन दर्ज करें", "Enter 4+ digit PIN")}
                disabled={busy}
                required
              />
              <button
                type="button"
                className="nk-pin-eye"
                onClick={() => setShowPin((s) => !s)}
                aria-label={showPin ? tr("पिन छिपाएँ", "Hide PIN") : tr("पिन दिखाएँ", "Show PIN")}
                disabled={busy}
              >
                {showPin ? <EyeOff size={18} aria-hidden="true" /> : <Eye size={18} aria-hidden="true" />}
              </button>
            </div>
          </label>

          {authError && (
            <p role="alert" style={{ color: "var(--tier-red)", fontWeight: 600, margin: 0 }}>
              {authError}
            </p>
          )}

          <button type="submit" className="nk-login-submit" disabled={busy}>
            {busy ? tr("लॉगिन हो रहा है...", "Signing in...") : tr("लॉगिन करें", "Login")}
          </button>

          {onOpenOverview && (
            <button type="button" className="nk-login-overview-link" onClick={onOpenOverview}>
              {tr("नन्हा कदम के बारे में जानें", "Learn about Nanha Kadam")}
            </button>
          )}
        </form>
      </div>
    </section>
  );
}
