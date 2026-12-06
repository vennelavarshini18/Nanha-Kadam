import { useState } from "react";
import { useLang } from "../lib/i18n.js";

const WARDS = [
  { ward_id: "ward_1", label_hi: "वार्ड 1 (AWC_SG_01)", label_en: "Ward 1 (AWC_SG_01)" },
  { ward_id: "ward_2", label_hi: "वार्ड 2 (AWC_SG_02)", label_en: "Ward 2 (AWC_SG_02)" },
  { ward_id: "ward_3", label_hi: "वार्ड 3 — हीरो वार्ड (AWC_SG_03)", label_en: "Ward 3 — Hero Ward (AWC_SG_03)" },
  { ward_id: "ward_4", label_hi: "वार्ड 4 (AWC_SG_04)", label_en: "Ward 4 (AWC_SG_04)" },
  { ward_id: "ward_5", label_hi: "वार्ड 5 (AWC_SG_05)", label_en: "Ward 5 (AWC_SG_05)" },
];

export default function LoginView({ onLogin, loading, onOpenOverview }) {
  const { lang, tr } = useLang();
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
      <p className="eyebrow">{tr("डेमो लॉगिन · दो-स्तरीय भूमिका", "Demo Login · Two-Tier Roles")}</p>
      <h2 id="login-heading">{tr("अपनी भूमिका चुनें", "Select Your Role")}</h2>

      <form onSubmit={handleSubmit} className="stack">
        <div className="role-grid" role="radiogroup" aria-label={tr("भूमिका", "Role")}>
          <button
            type="button"
            className={`role-btn ${role === "AWW" ? "active" : ""}`}
            onClick={() => setRole("AWW")}
            disabled={loading}
          >
            <strong>{tr("आंगनवाड़ी कार्यकर्ता (AWW)", "Anganwadi Worker (AWW)")}</strong>
            <span>{tr("अपने केंद्र के बच्चों की सूची और गृह भेंट", "Centre child queue & home visits")}</span>
          </button>

          <button
            type="button"
            className={`role-btn ${role === "MUKHYA_SEVIKA" ? "active" : ""}`}
            onClick={() => setRole("MUKHYA_SEVIKA")}
            disabled={loading}
          >
            <strong>{tr("मुख्य सेविका (Supervisor)", "Mukhya Sevika (Supervisor)")}</strong>
            <span>{tr("सभी 5 वार्डों का सेक्टर डैशबोर्ड", "Sector dashboard across all 5 wards")}</span>
          </button>
        </div>

        {role === "AWW" && (
          <label className="field">
            <span>{tr("आंगनवाड़ी केंद्र / वार्ड चुनें:", "Select Anganwadi Centre / Ward:")}</span>
            <select
              value={wardId}
              onChange={(e) => setWardId(e.target.value)}
              disabled={loading}
            >
              {WARDS.map((w) => (
                <option key={w.ward_id} value={w.ward_id}>
                  {lang === "en" ? w.label_en : w.label_hi}
                </option>
              ))}
            </select>
          </label>
        )}

        <button type="submit" className="primary-btn" disabled={loading}>
          {loading ? tr("डेटा लोड हो रहा है...", "Loading data...") : tr("शुरू करें", "Get Started")}
        </button>

        {onOpenOverview && (
          <button type="button" className="quiet-link-btn" onClick={onOpenOverview}>
            {tr("नन्हा कदम के बारे में जानें", "Learn about Nanha Kadam")}
          </button>
        )}
      </form>
    </section>
  );
}
