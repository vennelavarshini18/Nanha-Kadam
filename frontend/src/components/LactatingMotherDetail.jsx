import { useState } from "react";
import {
  ArrowLeft,
  Baby,
  Calendar,
  CheckCircle2,
  HeartPulse,
  Phone,
  Pill,
  PlusCircle,
  ShieldAlert,
  Sparkles,
} from "lucide-react";
import { useLang } from "../lib/i18n.js";
import {
  computeLactatingTriage,
  LACTATION_ISSUE_DEFS,
  PNC_VISIT_KEYS,
  POSTPARTUM_DANGER_SIGN_DEFS,
} from "../lib/lactatingMothers.js";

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

export default function LactatingMotherDetail({
  mother,
  linkedChild = null,
  onSelectChild = null,
  onUpdate,
  onBack,
  backLabel = null,
  readOnly = false,
}) {
  const { lang, tr, pickName } = useLang();
  const triage = computeLactatingTriage(mother);

  const [showVitalsForm, setShowVitalsForm] = useState(false);
  const [vitalsDraft, setVitalsDraft] = useState({
    hb_g_dl: String(mother.hb_g_dl ?? ""),
    weight_kg: String(mother.weight_kg ?? ""),
    maternal_muac_cm: String(mother.maternal_muac_cm ?? ""),
    bp_systolic: String(mother.bp_systolic ?? ""),
    bp_diastolic: String(mother.bp_diastolic ?? ""),
  });

  const displayName = lang === "hi" && mother.name_hi ? mother.name_hi : mother.name;
  const childDisplayName = linkedChild
    ? pickName(linkedChild.child)
    : mother.linked_child_name || tr("शिशु (0–6 माह)", "Infant (0–6 mo)");
  const childAgeLabel = linkedChild
    ? `${linkedChild.risk.ageMonths} ${tr("माह", "mo")}`
    : `${mother.linked_child_age_months ?? 0} ${tr("माह", "mo")}`;

  function applyPatch(patch) {
    if (readOnly) return;
    onUpdate({ ...mother, ...patch });
  }

  function handleSaveVitals(e) {
    e.preventDefault();
    if (readOnly) return;
    const hb = Number(vitalsDraft.hb_g_dl);
    const wt = Number(vitalsDraft.weight_kg);
    const muac = Number(vitalsDraft.maternal_muac_cm);
    const sys = Number(vitalsDraft.bp_systolic);
    const dia = Number(vitalsDraft.bp_diastolic);
    applyPatch({
      hb_g_dl: Number.isFinite(hb) && hb > 0 ? hb : mother.hb_g_dl,
      weight_kg: Number.isFinite(wt) && wt > 0 ? wt : mother.weight_kg,
      maternal_muac_cm: Number.isFinite(muac) && muac > 0 ? muac : mother.maternal_muac_cm,
      bp_systolic: Number.isFinite(sys) && sys > 0 ? sys : mother.bp_systolic,
      bp_diastolic: Number.isFinite(dia) && dia > 0 ? dia : mother.bp_diastolic,
    });
    setShowVitalsForm(false);
  }

  function handleTogglePnc(key) {
    if (readOnly) return;
    const prev = mother.pnc_visits?.[key] || { completed: false, date: null, overdue: false };
    const nextCompleted = !prev.completed;
    const today = new Date().toISOString().slice(0, 10);
    applyPatch({
      pnc_visits: {
        ...mother.pnc_visits,
        [key]: {
          completed: nextCompleted,
          date: nextCompleted ? prev.date || today : null,
          overdue: nextCompleted ? false : prev.overdue,
        },
      },
    });
  }

  function handleToggleLactationIssue(issueKey) {
    if (readOnly) return;
    const prev = Array.isArray(mother.lactation_issues) ? mother.lactation_issues : [];
    const next = prev.includes(issueKey)
      ? prev.filter((k) => k !== issueKey)
      : [...prev, issueKey];
    applyPatch({ lactation_issues: next });
  }

  function handleToggleDangerSign(key) {
    if (readOnly) return;
    applyPatch({
      danger_signs: {
        ...mother.danger_signs,
        [key]: !mother.danger_signs?.[key],
      },
    });
  }

  const anemiaBadgeClass =
    triage.anemiaLevel === "Severe"
      ? "bg-[#FEE2E2] text-[#991B1B]"
      : triage.anemiaLevel === "Mild/Moderate"
        ? "bg-[#FEF3C7] text-[#92400E]"
        : "bg-[#DCFCE7] text-[#166534]";

  return (
    <section className="stack pb-10" aria-labelledby="lm-detail-title">
      {/* Top Back & Triage Badge */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <button
          type="button"
          className="text-link-btn inline-flex items-center gap-1.5"
          onClick={onBack}
        >
          <ArrowLeft size={16} aria-hidden="true" />
          <span>{backLabel || tr("स्तनपान कराने वाली माताओं पर वापस", "Back to Lactating Mothers")}</span>
        </button>
        <TriageBadge status={triage.status} tr={tr} />
        {readOnly && <small>{tr("मातृ प्रोफ़ाइल पूर्वावलोकन", "Read-only maternal preview")}</small>}
      </div>

      {/* Urgent PNC Referral Banner */}
      {(triage.hasDangerSign || triage.status === "Urgent") && (
        <div
          role="alert"
          className="rounded-2xl bg-[#FEF2F2] border border-[#FCA5A5] p-4 flex items-start gap-3 text-[#7F1D1D]"
        >
          <ShieldAlert size={22} className="shrink-0 mt-0.5 text-[#DC2626]" aria-hidden="true" />
          <div className="flex-1 min-w-0">
            <strong className="block text-sm font-bold">
              {tr("तुरंत PNC रेफरल आवश्यक", "Urgent PNC Referral Required")}
            </strong>
            <p className="text-xs mt-1">
              {lang === "hi" ? triage.previewHi : triage.previewEn}
            </p>
          </div>
          <a
            href="tel:108"
            className="shrink-0 inline-flex items-center gap-1.5 rounded-full bg-[#DC2626] text-white text-xs font-bold px-3.5 py-2"
          >
            <Phone size={13} aria-hidden="true" />
            <span>{tr("108 कॉल", "Call 108")}</span>
          </a>
        </div>
      )}

      {/* 1. Delivery & Postpartum Summary */}
      <div className="rounded-2xl bg-white border border-[#E8DDD5] p-5 shadow-xs space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <span className="nk-avatar-illus" aria-hidden="true">
              <img src="/illustrations/mother-infant.png" alt="" />
            </span>
            <div>
              <h1 id="lm-detail-title" className="text-xl font-bold text-[#2B2129]">
                {displayName}
              </h1>
              <p className="text-xs text-[#6B5A68]">{triage.postpartumAgeLabel}</p>
            </div>
          </div>

          <button
            type="button"
            disabled={!linkedChild || !onSelectChild}
            onClick={() => linkedChild && onSelectChild?.(linkedChild.child.child_id)}
            className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-full text-xs font-bold border transition ${
              linkedChild && onSelectChild
                ? "bg-[#F3E8FA] border-[#C084FC] text-[#5E3A73] hover:bg-[#E9D5FF] cursor-pointer"
                : "bg-[#FAF7F4] border-[#E8DDD5] text-[#6B5A68]"
            }`}
          >
            <Baby size={15} aria-hidden="true" />
            <span>
              {tr("शिशु:", "Linked Child:")} {childDisplayName} ({childAgeLabel})
            </span>
          </button>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <div className="rounded-xl bg-[#FAF7F4] border border-[#E8DDD5] p-3">
            <span className="text-[11px] uppercase tracking-wide text-[#6B5A68] block">
              {tr("प्रसव तिथि", "Delivery Date")}
            </span>
            <strong className="text-sm text-[#2B2129] mt-0.5 block">{mother.delivery_date}</strong>
          </div>
          <div className="rounded-xl bg-[#FAF7F4] border border-[#E8DDD5] p-3">
            <span className="text-[11px] uppercase tracking-wide text-[#6B5A68] block">
              {tr("प्रसवोत्तर अवधि", "Postpartum Age")}
            </span>
            <strong className="text-sm text-[#2B2129] mt-0.5 block">{triage.postpartumAgeLabel}</strong>
          </div>
          <div className="rounded-xl bg-[#FAF7F4] border border-[#E8DDD5] p-3">
            <span className="text-[11px] uppercase tracking-wide text-[#6B5A68] block">
              {tr("प्रसव प्रकार", "Delivery Type")}
            </span>
            <strong className="text-sm text-[#2B2129] mt-0.5 block">{mother.delivery_type}</strong>
          </div>
          <div className="rounded-xl bg-[#FAF7F4] border border-[#E8DDD5] p-3">
            <span className="text-[11px] uppercase tracking-wide text-[#6B5A68] block">
              {tr("प्रसव स्थान", "Delivery Place")}
            </span>
            <strong className="text-sm text-[#2B2129] mt-0.5 block">{mother.delivery_place}</strong>
          </div>
        </div>
      </div>

      {/* 2. Maternal Health & Vitals */}
      <div className="rounded-2xl bg-white border border-[#E8DDD5] p-5 shadow-xs space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-bold text-[#2B2129] flex items-center gap-2">
            <HeartPulse size={18} className="text-[#5E3A73]" aria-hidden="true" />
            <span>{tr("मातृ स्वास्थ्य एवं जाँच", "Maternal Health & Vitals")}</span>
          </h2>
          {!readOnly && (
            <button
              type="button"
              onClick={() => setShowVitalsForm((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded-full bg-[#5E3A73] hover:bg-[#4A2C5C] text-white text-xs font-semibold px-3.5 py-1.5 cursor-pointer"
            >
              <PlusCircle size={14} aria-hidden="true" />
              <span>{showVitalsForm ? tr("रद्द करें", "Cancel") : tr("माप दर्ज करें", "Record Vitals")}</span>
            </button>
          )}
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <div className="rounded-xl bg-[#FAF7F4] border border-[#E8DDD5] p-3">
            <span className="text-[11px] text-[#6B5A68] block">{tr("हीमोग्लोबिन (Hb)", "Hemoglobin (Hb)")}</span>
            <strong className="text-base text-[#2B2129] block mt-0.5">{mother.hb_g_dl} g/dL</strong>
            <span className={`inline-block mt-1 px-2 py-0.5 rounded-full text-[11px] font-bold ${anemiaBadgeClass}`}>
              {triage.anemiaLevel}
            </span>
          </div>

          <div className="rounded-xl bg-[#FAF7F4] border border-[#E8DDD5] p-3">
            <span className="text-[11px] text-[#6B5A68] block">{tr("मातृ वजन", "Weight")}</span>
            <strong className="text-base text-[#2B2129] block mt-0.5">{mother.weight_kg} kg</strong>
          </div>

          <div className="rounded-xl bg-[#FAF7F4] border border-[#E8DDD5] p-3">
            <span className="text-[11px] text-[#6B5A68] block">{tr("मातृ MUAC", "Maternal MUAC")}</span>
            <strong className="text-base text-[#2B2129] block mt-0.5">{mother.maternal_muac_cm} cm</strong>
            {triage.lowMuac ? (
              <span className="inline-block mt-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-[#FEF3C7] text-[#92400E]">
                {tr("अल्पपोषण (<23 cm)", "Undernutrition (<23 cm)")}
              </span>
            ) : (
              <span className="text-xs text-[#166534]">{tr("सामान्य", "Normal")}</span>
            )}
          </div>

          <div className="rounded-xl bg-[#FAF7F4] border border-[#E8DDD5] p-3">
            <span className="text-[11px] text-[#6B5A68] block">{tr("रक्तचाप (BP)", "Blood Pressure")}</span>
            <strong className="text-base text-[#2B2129] block mt-0.5">
              {mother.bp_systolic}/{mother.bp_diastolic}
            </strong>
            {triage.highBpWithin6Wks ? (
              <span className="inline-block mt-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-[#FEE2E2] text-[#991B1B]">
                {tr("तुरंत BP जाँच", "High Postpartum BP")}
              </span>
            ) : (
              <span className="text-xs text-[#166534]">{tr("सामान्य", "Normal")}</span>
            )}
          </div>
        </div>

        {showVitalsForm && (
          <form onSubmit={handleSaveVitals} className="rounded-xl bg-[#F3E8FA]/50 border border-[#D8B4E2] p-4 space-y-3">
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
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
                {tr("MUAC (cm)", "MUAC (cm)")}
                <input
                  type="number"
                  step="0.1"
                  required
                  className="plain-input mt-1"
                  value={vitalsDraft.maternal_muac_cm}
                  onChange={(e) => setVitalsDraft((d) => ({ ...d, maternal_muac_cm: e.target.value }))}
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

      {/* 3. Postnatal Care (PNC) Visits */}
      <div className="rounded-2xl bg-white border border-[#E8DDD5] p-5 shadow-xs space-y-4">
        <h2 className="text-base font-bold text-[#2B2129] flex items-center gap-2">
          <Calendar size={18} className="text-[#5E3A73]" aria-hidden="true" />
          <span>{tr("प्रसवोत्तर देखभाल (PNC / HBNC विज़िट)", "Postnatal Care (PNC) Visits")}</span>
        </h2>

        <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-7 gap-2">
          {PNC_VISIT_KEYS.map(({ key, label }) => {
            const visit = mother.pnc_visits?.[key] || { completed: false, date: null, overdue: false };
            return (
              <button
                key={key}
                type="button"
                disabled={readOnly}
                onClick={() => handleTogglePnc(key)}
                className={`rounded-xl border p-2.5 text-left transition cursor-pointer ${
                  visit.completed
                    ? "bg-[#DCFCE7]/60 border-[#86EFAC]"
                    : visit.overdue
                      ? "bg-[#FEF3C7]/70 border-[#FCD34D]"
                      : "bg-[#FAF7F4] border-[#E8DDD5]"
                }`}
              >
                <div className="flex items-center justify-between">
                  <strong className="text-xs text-[#2B2129]">{label}</strong>
                  <CheckCircle2
                    size={14}
                    className={visit.completed ? "text-[#166534]" : "text-[#9CA3AF]"}
                    aria-hidden="true"
                  />
                </div>
                <span className="text-[10px] text-[#6B5A68] block mt-1 truncate">
                  {visit.completed
                    ? visit.date || tr("पूर्ण", "Done")
                    : visit.overdue
                      ? tr("बकाया", "Overdue")
                      : tr("आगामी", "Due")}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* 4. Breastfeeding & Infant Feeding Support */}
      <div className="rounded-2xl bg-white border border-[#E8DDD5] p-5 shadow-xs space-y-4">
        <h2 className="text-base font-bold text-[#2B2129] flex items-center gap-2">
          <Sparkles size={18} className="text-[#5E3A73]" aria-hidden="true" />
          <span>{tr("स्तनपान एवं शिशु आहार सहायता", "Breastfeeding & Infant Feeding Support")}</span>
        </h2>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-semibold text-[#2B2129]">
            {tr("जन्म के 1 घंटे के भीतर स्तनपान शुरू:", "Initiated within 1 hour of birth:")}
          </span>
          <div className="flex gap-2">
            {["Yes", "No"].map((opt) => (
              <button
                key={opt}
                type="button"
                disabled={readOnly}
                onClick={() => applyPatch({ early_initiation_1hr: opt })}
                className={`px-3 py-1.5 rounded-full text-xs font-semibold border cursor-pointer transition ${
                  mother.early_initiation_1hr === opt
                    ? "bg-[#5E3A73] text-white border-[#5E3A73]"
                    : "bg-white text-[#2B2129] border-[#E8DDD5]"
                }`}
              >
                {opt}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-semibold text-[#2B2129]">
            {tr("केवल स्तनपान (EBF) स्थिति:", "Exclusive Breastfeeding (EBF) Status:")}
          </span>
          <div className="flex flex-wrap gap-2">
            {["Active", "Mixed feeding", "Stopped"].map((st) => (
              <button
                key={st}
                type="button"
                disabled={readOnly}
                onClick={() => applyPatch({ ebf_status: st })}
                className={`px-3 py-1.5 rounded-full text-xs font-semibold border cursor-pointer transition ${
                  mother.ebf_status === st
                    ? st === "Stopped"
                      ? "bg-[#DC2626] text-white border-[#B91C1C]"
                      : "bg-[#5E3A73] text-white border-[#5E3A73]"
                    : "bg-white text-[#2B2129] border-[#E8DDD5]"
                }`}
              >
                {st}
              </button>
            ))}
          </div>
        </div>

        <div className="space-y-2">
          <span className="text-xs font-semibold text-[#2B2129] block">
            {tr("स्तनपान संबंधी समस्याएँ:", "Lactation Issues:")}
          </span>
          <div className="flex flex-wrap gap-2">
            {LACTATION_ISSUE_DEFS.map((issue) => {
              const active = (mother.lactation_issues || []).includes(issue.key);
              return (
                <button
                  key={issue.key}
                  type="button"
                  disabled={readOnly}
                  aria-pressed={active}
                  onClick={() => handleToggleLactationIssue(issue.key)}
                  className={`px-3 py-2 rounded-xl text-xs font-semibold border cursor-pointer transition ${
                    active
                      ? "bg-[#FEF3C7] text-[#92400E] border-[#FCD34D]"
                      : "bg-[#FAF7F4] text-[#2B2129] border-[#E8DDD5]"
                  }`}
                >
                  {active ? "✓ " : ""}
                  {lang === "hi" ? issue.labelHi : issue.labelEn}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* 5. Nutrition & Supplements */}
      <div className="rounded-2xl bg-white border border-[#E8DDD5] p-5 shadow-xs space-y-4">
        <h2 className="text-base font-bold text-[#2B2129] flex items-center gap-2">
          <Pill size={18} className="text-[#5E3A73]" aria-hidden="true" />
          <span>{tr("पोषण एवं पूरक (6 माह कोर्स)", "Nutrition & Supplements")}</span>
        </h2>

        <div className="flex flex-wrap gap-2.5">
          <button
            type="button"
            disabled={readOnly}
            aria-pressed={Boolean(mother.postpartum_ifa_adherent)}
            onClick={() => applyPatch({ postpartum_ifa_adherent: !mother.postpartum_ifa_adherent })}
            className={`px-3.5 py-2 rounded-full text-xs font-bold border cursor-pointer transition ${
              mother.postpartum_ifa_adherent
                ? "bg-[#DCFCE7] text-[#166534] border-[#86EFAC]"
                : "bg-[#FEF3C7] text-[#92400E] border-[#FCD34D]"
            }`}
          >
            {mother.postpartum_ifa_adherent ? tr("✓ प्रसवोत्तर IFA नियमित", "✓ Postpartum IFA") : tr("IFA छूटा हुआ", "IFA Missed")}
          </button>

          <button
            type="button"
            disabled={readOnly}
            aria-pressed={Boolean(mother.postpartum_calcium_adherent)}
            onClick={() => applyPatch({ postpartum_calcium_adherent: !mother.postpartum_calcium_adherent })}
            className={`px-3.5 py-2 rounded-full text-xs font-bold border cursor-pointer transition ${
              mother.postpartum_calcium_adherent
                ? "bg-[#DCFCE7] text-[#166534] border-[#86EFAC]"
                : "bg-[#FEF3C7] text-[#92400E] border-[#FCD34D]"
            }`}
          >
            {mother.postpartum_calcium_adherent
              ? tr("✓ प्रसवोत्तर कैल्शियम नियमित", "✓ Postpartum Calcium")
              : tr("कैल्शियम छूटा हुआ", "Calcium Missed")}
          </button>

          <button
            type="button"
            disabled={readOnly}
            aria-pressed={Boolean(mother.extra_meal_hydration_counselled)}
            onClick={() =>
              applyPatch({ extra_meal_hydration_counselled: !mother.extra_meal_hydration_counselled })
            }
            className={`px-3.5 py-2 rounded-full text-xs font-bold border cursor-pointer transition ${
              mother.extra_meal_hydration_counselled
                ? "bg-[#F3E8FA] text-[#5E3A73] border-[#C084FC]"
                : "bg-[#FAF7F4] text-[#6B5A68] border-[#E8DDD5]"
            }`}
          >
            {mother.extra_meal_hydration_counselled
              ? tr("✓ अतिरिक्त भोजन व पानी परामर्श पूर्ण", "✓ Extra Meal & Hydration Counselled")
              : tr("अतिरिक्त भोजन परामर्श बाकी", "Extra Meal Counselling Pending")}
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
                  mother.thr_status === st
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

      {/* 6. Postpartum Danger Signs (Quick Tap-to-Flag) */}
      <div className="rounded-2xl bg-white border border-[#E8DDD5] p-5 shadow-xs space-y-3">
        <h2 className="text-base font-bold text-[#2B2129] flex items-center gap-2">
          <ShieldAlert size={18} className="text-[#DC2626]" aria-hidden="true" />
          <span>{tr("प्रसवोत्तर खतरे के संकेत (टैप कर चिह्नित करें)", "Postpartum Danger Signs (Tap to Flag)")}</span>
        </h2>
        <div className="flex flex-wrap gap-2.5">
          {POSTPARTUM_DANGER_SIGN_DEFS.map((sign) => {
            const active = Boolean(mother.danger_signs?.[sign.key]);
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
    </section>
  );
}
