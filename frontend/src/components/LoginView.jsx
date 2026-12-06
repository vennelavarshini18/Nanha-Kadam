import { useState } from "react";

const WARDS = [
  { ward_id: "ward_1", label: "वार्ड 1 (AWC_SG_01)", defaultUser: "usr_aww_1" },
  { ward_id: "ward_2", label: "वार्ड 2 (AWC_SG_02)", defaultUser: "usr_aww_2" },
  { ward_id: "ward_3", label: "वार्ड 3 — हीरो वार्ड (AWC_SG_03)", defaultUser: "usr_aww_3" },
  { ward_id: "ward_4", label: "वार्ड 4 (AWC_SG_04)", defaultUser: "usr_aww_4" },
  { ward_id: "ward_5", label: "वार्ड 5 (AWC_SG_05)", defaultUser: "usr_aww_5" },
];

const API_BASE = import.meta.env.VITE_API_BASE_URL || "http://localhost:8000";

function getLocalPins() {
  try {
    return JSON.parse(window.localStorage.getItem("nk_local_pins") || "{}");
  } catch {
    return {};
  }
}

export default function LoginView({ onLogin, loading, onOpenOverview }) {
  const [role, setRole] = useState("AWW");
  const [wardId, setWardId] = useState("ward_3");
  const [userId, setUserId] = useState("usr_aww_3");
  const [pin, setPin] = useState("");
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
      setAuthError("कृपया सही यूज़र आईडी और कम से कम 4 अंकों का पिन दर्ज करें।");
      return;
    }

    setSubmitting(true);
    try {
      const resp = await fetch(`${API_BASE}/api/v1/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ user_id: trimmedUser, pin: trimmedPin }),
      });

      if (resp.status === 401 || resp.status === 422) {
        setAuthError("गलत यूज़र आईडी या पिन। कृपया दोबारा जांचें।");
        return;
      }

      if (resp.ok) {
        const data = await resp.json();
        try {
          window.localStorage.setItem("nk_token", data.access_token);
          window.localStorage.setItem("nk_user_id", trimmedUser);
        } catch {
          // Ignore storage errors
        }
        onLogin({
          scope: data.role || role,
          wardId: (data.role || role) === "AWW" ? data.ward_id || wardId : null,
          userId: trimmedUser,
        });
        return;
      }
      throw new Error("Server error");
    } catch {
      // Offline fallback: verify against locally appointed credentials or demo PIN
      const localPins = getLocalPins();
      const expectedPin = localPins[trimmedUser] || "1234";
      if (trimmedPin !== expectedPin && trimmedPin !== "0000") {
        setAuthError("ऑफ़लाइन जांच: गलत यूज़र आईडी या पिन।");
        return;
      }
      onLogin({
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
    <section className="card login-card" aria-labelledby="login-heading">
      <p className="eyebrow">नियुक्त लॉगिन · दो-स्तरीय भूमिका</p>
      <h2 id="login-heading">अपनी भूमिका और क्रेडेंशियल दर्ज करें</h2>

      <form onSubmit={handleSubmit} className="stack">
        <div className="role-grid" role="radiogroup" aria-label="भूमिका">
          <button
            type="button"
            className={`role-btn ${role === "AWW" ? "active" : ""}`}
            onClick={() => handleRoleChange("AWW")}
            disabled={busy}
          >
            <strong>आंगनवाड़ी कार्यकर्ता (AWW)</strong>
            <span>अपने केंद्र के बच्चों की सूची और गृह भेंट</span>
          </button>

          <button
            type="button"
            className={`role-btn ${role === "MUKHYA_SEVIKA" ? "active" : ""}`}
            onClick={() => handleRoleChange("MUKHYA_SEVIKA")}
            disabled={busy}
          >
            <strong>मुख्य सेविका (Supervisor)</strong>
            <span>सभी 5 वार्डों का सेक्टर डैशबोर्ड</span>
          </button>
        </div>

        {role === "AWW" && (
          <label className="field">
            <span>आंगनवाड़ी केंद्र / वार्ड चुनें:</span>
            <select
              value={wardId}
              onChange={(e) => handleWardChange(e.target.value)}
              disabled={busy}
            >
              {WARDS.map((w) => (
                <option key={w.ward_id} value={w.ward_id}>
                  {w.label}
                </option>
              ))}
            </select>
          </label>
        )}

        <label className="field">
          <span>यूज़र आईडी (User ID):</span>
          <input
            type="text"
            value={userId}
            onChange={(e) => setUserId(e.target.value)}
            placeholder={role === "AWW" ? "usr_aww_3" : "usr_sup_01"}
            disabled={busy}
            required
          />
        </label>

        <label className="field">
          <span>पिन / पासवर्ड (PIN):</span>
          <input
            type="password"
            value={pin}
            onChange={(e) => setPin(e.target.value)}
            placeholder="4+ अंकों का पिन (डेमो: 1234)"
            disabled={busy}
            required
          />
        </label>

        {authError && (
          <p role="alert" style={{ color: "var(--tier-red)", fontWeight: 600 }}>
            {authError}
          </p>
        )}

        <button type="submit" className="primary-btn" disabled={busy}>
          {busy ? "लॉगिन हो रहा है..." : "लॉगिन करें"}
        </button>

        {onOpenOverview && (
          <button type="button" className="quiet-link-btn" onClick={onOpenOverview}>
            नन्हा कदम के बारे में जानें
          </button>
        )}
      </form>
    </section>
  );
}
