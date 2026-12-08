import { useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  Baby,
  Calendar,
  CheckCircle2,
  HeartPulse,
  Hospital,
  Phone,
  Pill,
  PlusCircle,
  ShieldAlert,
  Syringe,
} from "lucide-react";
import { useLang } from "../lib/i18n.js";
import { computePregnantTriage, DANGER_SIGN_DEFS } from "../lib/pregnantWomen.js";

function TriageBadge({ status, tr }) {
  const styles = {
    Urgent: "bg-[#FEE2E2] text-[#991B1B] border-[#FCA5A5]",
    Watch: "bg-[#FEF3C7] text-[#92400E] border-[#FCD34D]",
    Healthy: "bg-[#DCFCE7] text-[#166534] border-[#86EFAC]",
  };
  const labels = {
    Urgent: tr("तुरंत (Urgent)", "Urgent"),
    Watch: tr("ध्यान दें (Watch)", "Watch"),
    Healthy: tr("ठीक है (Healthy)", "Healthy"),
  };
  return (
    <span className={`inline-flex items-center px-3 py-1 rounded-full text-xs font-bold border ${styles[status] || styles.Watch}`}>
      {labels[status] || status}
    </span>
  );
}

export default function PregnantWomanDetail({ woman, onUpdate, onBack, backLabel = null, readOnly = false }) {
  const { lang, tr } = useLang();
  const triage = computePregnantTriage(woman);

  const latestWeight =
    woman.weight_history && woman.weight_history.length > 0
      ? woman.weight_history[woman.weight_history.length - 1].weight_kg
      : null;

  const [showVitalsForm, setShowVitalsForm] = useState(false);
  const [vitalsDraft, setVitalsDraft] = useState({
    weight_kg: latestWeight != null ? String(latestWeight) : "",
    hb_g_dl: String(woman.hb_g_dl ?? ""),
    bp_systolic: String(woman.bp_systolic ?? ""),
    bp_diastolic: String(woman.bp_diastolic ?? ""),
    blood_sugar_mg_dl: woman.blood_sugar_mg_dl != null ? String(woman.blood_sugar_mg_dl) : "",
  });

  const [editingBirth, setEditingBirth] = useState(false);
  const [birthDraft, setBirthDraft] = useState({
    delivery_hospital: woman.delivery_hospital || "",
    emergency_transport: woman.emergency_transport || "108",
    asha_name: woman.asha_name || "",
    asha_phone: woman.asha_phone || "",
  });

  const displayName = lang === "hi" && woman.name_hi ? woman.name_hi : woman.name;

  function applyPatch(patch) {
    if (readOnly) return;
    onUpdate({ ...woman, ...patch });
  }

  function handleSaveVitals(e) {
    e.preventDefault();
    if (readOnly) return;
    const today = new Date().toISOString().slice(0, 10);
    const parsedWeight = Number(vitalsDraft.weight_kg);
    const parsedHb = Number(vitalsDraft.hb_g_dl);
    const parsedSys = Number(vitalsDraft.bp_systolic);
    const parsedDia = Number(vitalsDraft.bp_diastolic);
    const parsedSugar = vitalsDraft.blood_sugar_mg_dl.trim() === "" ? null : Number(vitalsDraft.blood_sugar_mg_dl);

    const nextHistory = [...(woman.weight_history || [])];
    let nextGain = woman.monthly_weight_gain_kg ?? 0;
    if (Number.isFinite(parsedWeight) && parsedWeight > 0) {
      if (latestWeight != null) {
        nextGain = Number((parsedWeight - latestWeight).toFixed(1));
      }
      nextHistory.push({ date: today, weight_kg: parsedWeight });
    }

    applyPatch({
      weight_history: nextHistory,
      monthly_weight_gain_kg: nextGain,
      hb_g_dl: Number.isFinite(parsedHb) && parsedHb > 0 ? parsedHb : woman.hb_g_dl,
      bp_systolic: Number.isFinite(parsedSys) && parsedSys > 0 ? parsedSys : woman.bp_systolic,
      bp_diastolic: Number.isFinite(parsedDia) && parsedDia > 0 ? parsedDia : woman.bp_diastolic,
      blood_sugar_mg_dl: parsedSugar !== null && Number.isFinite(parsedSugar) ? parsedSugar : null,
    });
    setShowVitalsForm(false);
  }

  function handleToggleAnc(key) {
    if (readOnly) return;
    const prev = woman.anc_visits?.[key] || { completed: false, date: null, overdue: false };
    const nextCompleted = !prev.completed;
    const today = new Date().toISOString().slice(0, 10);
    applyPatch({
      anc_visits: {
        ...woman.anc_visits,
        [key]: {
          completed: nextCompleted,
          date: nextCompleted ? prev.date || today : null,
          overdue: nextCompleted ? false : prev.overdue,
        },
      },
    });
  }

  function handleTdChange(nextStatus) {
    if (readOnly) return;
    const today = new Date().toISOString().slice(0, 10);
    applyPatch({
      td_vaccine: {
        status: nextStatus,
        date: nextStatus === "Pending" ? null : today,
        overdue: nextStatus === "Pending",
      },
    });
  }

  function handleToggleDangerSign(key) {
    if (readOnly) return;
    applyPatch({
      danger_signs: {
        ...woman.danger_signs,
        [key]: !woman.danger_signs?.[key],
      },
    });
  }

  function handleSaveBirth(e) {
    e.preventDefault();
    if (readOnly) return;
    applyPatch(birthDraft);
    setEditingBirth(false);
  }

  const anemiaBadgeClass =
    triage.anemiaLevel === "Severe"
      ? "bg-[#FEE2E2] text-[#991B1B]"
      : triage.anemiaLevel === "Mild/Moderate"
        ? "bg-[#FEF3C7] text-[#92400E]"
        : "bg-[#DCFCE7] text-[#166534]";

  return (
    <section className="stack pb-10" aria-labelledby="pw-detail-title">
      {/* Top Back & Identity Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <button
          type="button"
          className="text-link-btn inline-flex items-center gap-1.5"
          onClick={onBack}
        >
          <ArrowLeft size={16} aria-hidden="true" />
          <span>{backLabel || tr("गर्भवती महिलाओं की सूची पर वापस", "Back to Pregnant Women")}</span>
        </button>
        <TriageBadge status={triage.status} tr={tr} />
        {readOnly && <small>{tr("मातृ प्रोफ़ाइल पूर्वावलोकन", "Read-only maternal preview")}</small>}
      </div>

      {/* Urgent PHC Referral Banner */}
      {(triage.hasDangerSign || triage.status === "Urgent") && (
        <div
          role="alert"
          className="rounded-2xl bg-[#FEF2F2] border border-[#FCA5A5] p-4 flex items-start gap-3 text-[#7F1D1D]"
        >
          <ShieldAlert size={22} className="shrink-0 mt-0.5 text-[#DC2626]" aria-hidden="true" />
          <div className="flex-1 min-w-0">
            <strong className="block text-sm font-bold">
              {tr("तुरंत PHC/CHC रेफरल आवश्यक", "Immediate PHC / CHC Referral Required")}
            </strong>
            <p className="text-xs mt-1">
              {lang === "hi" ? triage.previewHi : triage.previewEn}
            </p>
          </div>
          <a
            href={`tel:${woman.emergency_transport || "108"}`}
            className="shrink-0 inline-flex items-center gap-1.5 rounded-full bg-[#DC2626] text-white text-xs font-bold px-3.5 py-2"
          >
            <Phone size={13} aria-hidden="true" />
            <span>{tr("108 कॉल", `Call ${woman.emergency_transport || "108"}`)}</span>
          </a>
        </div>
      )}

      {/* 1. Pregnancy Timeline & Risk Profile */}
      <div className="rounded-2xl bg-white border border-[#E8DDD5] p-5 shadow-xs space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <span className="nk-avatar-illus" aria-hidden="true">
              <img src="/illustrations/pregnant-woman.png" alt="" />
            </span>
            <div>
              <h1 id="pw-detail-title" className="text-xl font-bold text-[#2B2129]">
                {displayName}
              </h1>
              <p className="text-xs text-[#6B5A68]">
                {tr(`उम्र ${woman.age} वर्ष · कद ${woman.height_cm} सेमी`, `Age ${woman.age} yrs · Height ${woman.height_cm} cm`)}
              </p>
            </div>
          </div>

          {woman.hrp_flags && woman.hrp_flags.length > 0 && (
            <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-[#F3E8FA] border border-[#C084FC] text-[#5E3A73] text-xs font-bold">
              <AlertTriangle size={14} aria-hidden="true" />
              <span>{tr("उच्च जोखिम गर्भावस्था (HRP)", "High-Risk Pregnancy (HRP)")}</span>
            </span>
          )}
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
          <div className="rounded-xl bg-[#FAF7F4] border border-[#E8DDD5] p-3">
            <span className="text-[11px] uppercase tracking-wide text-[#6B5A68] block">
              {tr("गर्भावस्था अवधि", "Gestational Age")}
            </span>
            <strong className="text-sm text-[#2B2129] mt-0.5 block">
              {woman.gestational_weeks} {tr("सप्ताह", "wks")} ({woman.trimester} {tr("तिमाही", "Tri")})
            </strong>
          </div>
          <div className="rounded-xl bg-[#FAF7F4] border border-[#E8DDD5] p-3">
            <span className="text-[11px] uppercase tracking-wide text-[#6B5A68] block">LMP</span>
            <strong className="text-sm text-[#2B2129] mt-0.5 block">{woman.lmp_date}</strong>
          </div>
          <div className="rounded-xl bg-[#FAF7F4] border border-[#E8DDD5] p-3 col-span-2 sm:col-span-1">
            <span className="text-[11px] uppercase tracking-wide text-[#6B5A68] block">
              {tr("संभावित प्रसव तिथि (EDD)", "Expected Delivery (EDD)")}
            </span>
            <strong className="text-sm text-[#2B2129] mt-0.5 block">{woman.edd_date}</strong>
          </div>
        </div>

        {woman.hrp_flags && woman.hrp_flags.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {woman.hrp_flags.map((flag) => (
              <span
                key={flag}
                className="px-2.5 py-1 rounded-full text-xs font-medium bg-[#FCE7F3] text-[#9D174D] border border-[#FBCFE8]"
              >
                {flag}
              </span>
            ))}
          </div>
        )}
      </div>

      {/* 2. Vitals & Measurements (VHSND / ANC) */}
      <div className="rounded-2xl bg-white border border-[#E8DDD5] p-5 shadow-xs space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-bold text-[#2B2129] flex items-center gap-2">
            <HeartPulse size={18} className="text-[#5E3A73]" aria-hidden="true" />
            <span>{tr("स्वास्थ्य जाँच (VHSND / ANC)", "Vitals & Measurements (VHSND / ANC)")}</span>
          </h2>
          {!readOnly && (
            <button
              type="button"
              onClick={() => setShowVitalsForm((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded-full bg-[#5E3A73] hover:bg-[#4A2C5C] text-white text-xs font-semibold px-3.5 py-1.5 cursor-pointer"
            >
              <PlusCircle size={14} aria-hidden="true" />
              <span>{showVitalsForm ? tr("रद्द करें", "Cancel") : tr("नया माप दर्ज करें", "Record Vitals")}</span>
            </button>
          )}
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <div className="rounded-xl bg-[#FAF7F4] border border-[#E8DDD5] p-3">
            <span className="text-[11px] text-[#6B5A68] block">{tr("वजन एवं वृद्धि", "Weight & Gain")}</span>
            <strong className="text-base text-[#2B2129] block mt-0.5">
              {latestWeight != null ? `${latestWeight} kg` : "—"}
            </strong>
            <span className={`text-xs font-semibold ${triage.lowWeightGain ? "text-[#B45309]" : "text-[#166534]"}`}>
              {woman.monthly_weight_gain_kg >= 0 ? "+" : ""}
              {woman.monthly_weight_gain_kg} kg/mo
              {triage.lowWeightGain ? tr(" (कम)", " (Low)") : ""}
            </span>
          </div>

          <div className="rounded-xl bg-[#FAF7F4] border border-[#E8DDD5] p-3">
            <span className="text-[11px] text-[#6B5A68] block">{tr("हीमोग्लोबिन (Hb)", "Hemoglobin (Hb)")}</span>
            <strong className="text-base text-[#2B2129] block mt-0.5">{woman.hb_g_dl} g/dL</strong>
            <span className={`inline-block mt-1 px-2 py-0.5 rounded-full text-[11px] font-bold ${anemiaBadgeClass}`}>
              {triage.anemiaLevel}
            </span>
          </div>

          <div className="rounded-xl bg-[#FAF7F4] border border-[#E8DDD5] p-3">
            <span className="text-[11px] text-[#6B5A68] block">{tr("रक्तचाप (BP)", "Blood Pressure")}</span>
            <strong className="text-base text-[#2B2129] block mt-0.5">
              {woman.bp_systolic}/{woman.bp_diastolic}
            </strong>
            {triage.preEclampsia ? (
              <span className="inline-block mt-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-[#FEE2E2] text-[#991B1B]">
                {tr("प्री-एक्लेम्पसिया जोखिम", "Pre-eclampsia Alert")}
              </span>
            ) : (
              <span className="text-xs text-[#166534]">{tr("सामान्य", "Normal")}</span>
            )}
          </div>

          <div className="rounded-xl bg-[#FAF7F4] border border-[#E8DDD5] p-3">
            <span className="text-[11px] text-[#6B5A68] block">{tr("ब्लड शुगर (GDM)", "Blood Sugar (GDM)")}</span>
            <strong className="text-base text-[#2B2129] block mt-0.5">
              {woman.blood_sugar_mg_dl != null ? `${woman.blood_sugar_mg_dl} mg/dL` : tr("दर्ज नहीं", "Not tested")}
            </strong>
          </div>
        </div>

        {showVitalsForm && (
          <form onSubmit={handleSaveVitals} className="rounded-xl bg-[#F3E8FA]/50 border border-[#D8B4E2] p-4 space-y-3">
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
              <label className="text-xs font-medium text-[#2B2129]">
                {tr("वजन (kg)", "Weight (kg)")}
                <input
                  type="number"
                  step="0.1"
                  required
                  className="plain-input mt-1"
                  value={vitalsDraft.weight_kg}
                  onChange={(e) => setVitalsDraft((d) => ({ ...d, weight_kg: e.target.value }))}
                />
              </label>
              <label className="text-xs font-medium text-[#2B2129]">
                {tr("Hb (g/dL)", "Hb (g/dL)")}
                <input
                  type="number"
                  step="0.1"
                  required
                  className="plain-input mt-1"
                  value={vitalsDraft.hb_g_dl}
                  onChange={(e) => setVitalsDraft((d) => ({ ...d, hb_g_dl: e.target.value }))}
                />
              </label>
              <label className="text-xs font-medium text-[#2B2129]">
                {tr("BP सिस्टोलिक", "BP Systolic")}
                <input
                  type="number"
                  required
                  className="plain-input mt-1"
                  value={vitalsDraft.bp_systolic}
                  onChange={(e) => setVitalsDraft((d) => ({ ...d, bp_systolic: e.target.value }))}
                />
              </label>
              <label className="text-xs font-medium text-[#2B2129]">
                {tr("BP डायस्टोलिक", "BP Diastolic")}
                <input
                  type="number"
                  required
                  className="plain-input mt-1"
                  value={vitalsDraft.bp_diastolic}
                  onChange={(e) => setVitalsDraft((d) => ({ ...d, bp_diastolic: e.target.value }))}
                />
              </label>
              <label className="text-xs font-medium text-[#2B2129] col-span-2 sm:col-span-1">
                {tr("शुगर (वैकल्पिक)", "Sugar (Optional)")}
                <input
                  type="number"
                  className="plain-input mt-1"
                  value={vitalsDraft.blood_sugar_mg_dl}
                  onChange={(e) => setVitalsDraft((d) => ({ ...d, blood_sugar_mg_dl: e.target.value }))}
                />
              </label>
            </div>
            <div className="flex justify-end">
              <button
                type="submit"
                className="rounded-full bg-[#5E3A73] hover:bg-[#4A2C5C] text-white text-xs font-bold px-4 py-2 cursor-pointer"
              >
                {tr("माप सहेजें", "Save Vitals")}
              </button>
            </div>
          </form>
        )}
      </div>

      {/* 3. ANC Checkups & Vaccines */}
      <div className="rounded-2xl bg-white border border-[#E8DDD5] p-5 shadow-xs space-y-4">
        <h2 className="text-base font-bold text-[#2B2129] flex items-center gap-2">
          <Calendar size={18} className="text-[#5E3A73]" aria-hidden="true" />
          <span>{tr("ANC जांच एवं टीकाकरण", "ANC Checkups & Vaccines")}</span>
        </h2>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
          {["anc1", "anc2", "anc3", "anc4"].map((key, idx) => {
            const visit = woman.anc_visits?.[key] || { completed: false, date: null, overdue: false };
            return (
              <button
                key={key}
                type="button"
                disabled={readOnly}
                onClick={() => handleToggleAnc(key)}
                className={`rounded-xl border p-3 text-left transition cursor-pointer ${
                  visit.completed
                    ? "bg-[#DCFCE7]/60 border-[#86EFAC]"
                    : visit.overdue
                      ? "bg-[#FEF3C7]/70 border-[#FCD34D]"
                      : "bg-[#FAF7F4] border-[#E8DDD5]"
                }`}
              >
                <div className="flex items-center justify-between">
                  <strong className="text-sm text-[#2B2129]">ANC {idx + 1}</strong>
                  <CheckCircle2
                    size={16}
                    className={visit.completed ? "text-[#166534]" : "text-[#9CA3AF]"}
                    aria-hidden="true"
                  />
                </div>
                <span className="text-[11px] text-[#6B5A68] block mt-1">
                  {visit.completed
                    ? visit.date || tr("पूर्ण", "Completed")
                    : visit.overdue
                      ? tr("बकाया (Overdue)", "Overdue")
                      : tr("आगामी", "Upcoming")}
                </span>
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <div className="flex items-center gap-2 text-sm font-semibold text-[#2B2129]">
            <Syringe size={16} className="text-[#5E3A73]" aria-hidden="true" />
            <span>{tr("Td टीकाकरण:", "Td Vaccination:")}</span>
          </div>
          <div className="flex flex-wrap gap-2">
            {["Pending", "Td1", "Td2", "Td Booster"].map((opt) => (
              <button
                key={opt}
                type="button"
                disabled={readOnly}
                onClick={() => handleTdChange(opt)}
                className={`px-3 py-1.5 rounded-full text-xs font-semibold border cursor-pointer transition ${
                  woman.td_vaccine?.status === opt
                    ? "bg-[#5E3A73] text-white border-[#5E3A73]"
                    : "bg-white text-[#2B2129] border-[#E8DDD5] hover:border-[#7C5295]"
                }`}
              >
                {opt}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* 4. Nutrition & Supplements */}
      <div className="rounded-2xl bg-white border border-[#E8DDD5] p-5 shadow-xs space-y-4">
        <h2 className="text-base font-bold text-[#2B2129] flex items-center gap-2">
          <Pill size={18} className="text-[#5E3A73]" aria-hidden="true" />
          <span>{tr("पोषण एवं पूरक गोलियाँ", "Nutrition & Supplements")}</span>
        </h2>

        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-[#FAF7F4] border border-[#E8DDD5] p-3">
          <div>
            <span className="text-xs text-[#6B5A68] block">
              {tr("प्राप्त IFA गोलियाँ", "IFA Tablets Received")}
            </span>
            <strong className="text-base text-[#2B2129]">{woman.ifa_tablets_received}</strong>
          </div>
          {!readOnly && (
            <div className="flex items-center gap-2">
              <button
                type="button"
                className="px-2.5 py-1 rounded-full border border-[#E8DDD5] bg-white text-xs font-bold cursor-pointer"
                onClick={() =>
                  applyPatch({ ifa_tablets_received: Math.max(0, (woman.ifa_tablets_received || 0) - 30) })
                }
              >
                -30
              </button>
              <button
                type="button"
                className="px-2.5 py-1 rounded-full bg-[#5E3A73] text-white text-xs font-bold cursor-pointer"
                onClick={() =>
                  applyPatch({ ifa_tablets_received: (woman.ifa_tablets_received || 0) + 30 })
                }
              >
                +30
              </button>
            </div>
          )}
        </div>

        <div className="flex flex-wrap gap-2.5">
          <button
            type="button"
            disabled={readOnly}
            aria-pressed={Boolean(woman.ifa_adherent)}
            onClick={() => applyPatch({ ifa_adherent: !woman.ifa_adherent })}
            className={`px-3.5 py-2 rounded-full text-xs font-bold border cursor-pointer transition ${
              woman.ifa_adherent
                ? "bg-[#DCFCE7] text-[#166534] border-[#86EFAC]"
                : "bg-[#FEF3C7] text-[#92400E] border-[#FCD34D]"
            }`}
          >
            {woman.ifa_adherent ? tr("✓ IFA नियमित", "✓ IFA Adherent") : tr("IFA छूटा हुआ", "IFA Missed")}
          </button>

          <button
            type="button"
            disabled={readOnly}
            aria-pressed={Boolean(woman.calcium_adherent)}
            onClick={() => applyPatch({ calcium_adherent: !woman.calcium_adherent })}
            className={`px-3.5 py-2 rounded-full text-xs font-bold border cursor-pointer transition ${
              woman.calcium_adherent
                ? "bg-[#DCFCE7] text-[#166534] border-[#86EFAC]"
                : "bg-[#FEF3C7] text-[#92400E] border-[#FCD34D]"
            }`}
          >
            {woman.calcium_adherent
              ? tr("✓ कैल्शियम नियमित", "✓ Calcium Adherent")
              : tr("कैल्शियम छूटा हुआ", "Calcium Missed")}
          </button>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <span className="text-xs font-semibold text-[#2B2129]">
            {tr("मासिक THR स्थिति:", "Monthly THR Status:")}
          </span>
          <div className="flex flex-wrap gap-2">
            {["Received", "Pending", "Stockout"].map((st) => (
              <button
                key={st}
                type="button"
                disabled={readOnly}
                onClick={() => applyPatch({ thr_status: st })}
                className={`px-3 py-1.5 rounded-full text-xs font-semibold border cursor-pointer transition ${
                  woman.thr_status === st
                    ? "bg-[#5E3A73] text-white border-[#5E3A73]"
                    : "bg-white text-[#2B2129] border-[#E8DDD5] hover:border-[#7C5295]"
                }`}
              >
                {st}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* 5. Danger Signs (Quick Tap-to-Flag) */}
      <div className="rounded-2xl bg-white border border-[#E8DDD5] p-5 shadow-xs space-y-3">
        <h2 className="text-base font-bold text-[#2B2129] flex items-center gap-2">
          <Baby size={18} className="text-[#DC2626]" aria-hidden="true" />
          <span>{tr("खतरे के संकेत (टैप कर चिह्नित करें)", "Danger Signs (Tap to Flag)")}</span>
        </h2>
        <div className="flex flex-wrap gap-2.5">
          {DANGER_SIGN_DEFS.map((sign) => {
            const active = Boolean(woman.danger_signs?.[sign.key]);
            return (
              <button
                key={sign.key}
                type="button"
                disabled={readOnly}
                aria-pressed={active}
                onClick={() => handleToggleDangerSign(sign.key)}
                className={`px-4 py-2.5 rounded-2xl text-xs font-bold border text-left transition cursor-pointer ${
                  active
                    ? "bg-[#DC2626] text-white border-[#B91C1C]"
                    : "bg-[#FAF7F4] text-[#2B2129] border-[#E8DDD5] hover:border-[#DC2626]"
                }`}
              >
                {active ? "⚠ " : ""}
                {lang === "hi" ? sign.labelHi : sign.labelEn}
              </button>
            );
          })}
        </div>
      </div>

      {/* 6. Birth Preparedness */}
      <div className="rounded-2xl bg-white border border-[#E8DDD5] p-5 shadow-xs space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-base font-bold text-[#2B2129] flex items-center gap-2">
            <Hospital size={18} className="text-[#5E3A73]" aria-hidden="true" />
            <span>{tr("प्रसव पूर्व तैयारी", "Birth Preparedness")}</span>
          </h2>
          {!readOnly && (
            <button
              type="button"
              onClick={() => setEditingBirth((v) => !v)}
              className="text-xs font-semibold text-[#5E3A73] cursor-pointer"
            >
              {editingBirth ? tr("रद्द करें", "Cancel") : tr("संपादित करें", "Edit")}
            </button>
          )}
        </div>

        {editingBirth ? (
          <form onSubmit={handleSaveBirth} className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="text-xs font-medium text-[#2B2129]">
              {tr("प्रसव अस्पताल (PHC/CHC)", "Delivery Hospital (PHC/CHC)")}
              <input
                type="text"
                className="plain-input mt-1"
                value={birthDraft.delivery_hospital}
                onChange={(e) => setBirthDraft((d) => ({ ...d, delivery_hospital: e.target.value }))}
              />
            </label>
            <label className="text-xs font-medium text-[#2B2129]">
              {tr("आपातकालीन वाहन", "Emergency Transport")}
              <input
                type="text"
                className="plain-input mt-1"
                value={birthDraft.emergency_transport}
                onChange={(e) => setBirthDraft((d) => ({ ...d, emergency_transport: e.target.value }))}
              />
            </label>
            <label className="text-xs font-medium text-[#2B2129]">
              {tr("ASHA का नाम", "ASHA Name")}
              <input
                type="text"
                className="plain-input mt-1"
                value={birthDraft.asha_name}
                onChange={(e) => setBirthDraft((d) => ({ ...d, asha_name: e.target.value }))}
              />
            </label>
            <label className="text-xs font-medium text-[#2B2129]">
              {tr("ASHA फ़ोन", "ASHA Phone")}
              <input
                type="tel"
                className="plain-input mt-1"
                value={birthDraft.asha_phone}
                onChange={(e) => setBirthDraft((d) => ({ ...d, asha_phone: e.target.value }))}
              />
            </label>
            <div className="sm:col-span-2 flex justify-end">
              <button
                type="submit"
                className="rounded-full bg-[#5E3A73] text-white text-xs font-bold px-4 py-2 cursor-pointer"
              >
                {tr("सहेजें", "Save Plan")}
              </button>
            </div>
          </form>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
            <div className="rounded-xl bg-[#FAF7F4] border border-[#E8DDD5] p-3">
              <span className="text-[#6B5A68] block">{tr("प्रसव केंद्र", "Delivery Facility")}</span>
              <strong className="text-sm text-[#2B2129] mt-0.5 block">{woman.delivery_hospital}</strong>
            </div>
            <div className="rounded-xl bg-[#FAF7F4] border border-[#E8DDD5] p-3 flex items-center justify-between">
              <div>
                <span className="text-[#6B5A68] block">{tr("आपातकालीन एम्बुलेंस", "Emergency Transport")}</span>
                <strong className="text-sm text-[#2B2129] mt-0.5 block">{woman.emergency_transport || "108"}</strong>
              </div>
              <a
                href={`tel:${woman.emergency_transport || "108"}`}
                className="inline-flex items-center gap-1 rounded-full bg-[#5E3A73] text-white font-bold px-3 py-1.5"
              >
                <Phone size={12} aria-hidden="true" />
                <span>{tr("कॉल", "Call")}</span>
              </a>
            </div>
            <div className="rounded-xl bg-[#FAF7F4] border border-[#E8DDD5] p-3 flex items-center justify-between">
              <div>
                <span className="text-[#6B5A68] block">{tr("ASHA संपर्क", "ASHA Contact")}</span>
                <strong className="text-sm text-[#2B2129] mt-0.5 block">{woman.asha_name}</strong>
              </div>
              <a
                href={`tel:${woman.asha_phone}`}
                className="inline-flex items-center gap-1 rounded-full border border-[#5E3A73] text-[#5E3A73] font-bold px-3 py-1.5"
              >
                <Phone size={12} aria-hidden="true" />
                <span>{woman.asha_phone}</span>
              </a>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
