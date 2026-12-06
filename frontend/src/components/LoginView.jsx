import { useState } from "react";

const WARDS = [
  { ward_id: "ward_1", label: "वार्ड 1 (AWC_SG_01)" },
  { ward_id: "ward_2", label: "वार्ड 2 (AWC_SG_02)" },
  { ward_id: "ward_3", label: "वार्ड 3 — हीरो वार्ड (AWC_SG_03)" },
  { ward_id: "ward_4", label: "वार्ड 4 (AWC_SG_04)" },
  { ward_id: "ward_5", label: "वार्ड 5 (AWC_SG_05)" },
];

export default function LoginView({ onLogin, loading, onOpenOverview }) {
  const [role, setRole] = useState("AWW");
  const [wardId, setWardId] = useState("ward_3");

  function handleSubmit(e) {
    e.preventDefault();
    onLogin({
      scope: role,
      wardId: role === "AWW" ? wardId : null,
    });
  }

  return (
    <section className="card login-card" aria-labelledby="login-heading">
      <p className="eyebrow">डेमो लॉगिन · दो-स्तरीय भूमिका</p>
      <h2 id="login-heading">अपनी भूमिका चुनें</h2>

      <form onSubmit={handleSubmit} className="stack">
        <div className="role-grid" role="radiogroup" aria-label="भूमिका">
          <button
            type="button"
            className={`role-btn ${role === "AWW" ? "active" : ""}`}
            onClick={() => setRole("AWW")}
            disabled={loading}
          >
            <strong>आंगनवाड़ी कार्यकर्ता (AWW)</strong>
            <span>अपने केंद्र के बच्चों की सूची और गृह भेंट</span>
          </button>

          <button
            type="button"
            className={`role-btn ${role === "MUKHYA_SEVIKA" ? "active" : ""}`}
            onClick={() => setRole("MUKHYA_SEVIKA")}
            disabled={loading}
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
              onChange={(e) => setWardId(e.target.value)}
              disabled={loading}
            >
              {WARDS.map((w) => (
                <option key={w.ward_id} value={w.ward_id}>
                  {w.label}
                </option>
              ))}
            </select>
          </label>
        )}

        <button type="submit" className="primary-btn" disabled={loading}>
          {loading ? "डेटा लोड हो रहा है..." : "शुरू करें"}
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
