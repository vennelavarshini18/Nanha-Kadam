import { ArrowLeft, HeartHandshake, ShieldCheck, Sparkles } from "lucide-react";
import { useLang } from "../lib/i18n.js";

const TIER_BADGE = {
  RED: {
    hi: "तुरंत",
    en: "Urgent",
    cls: "bg-[#FBEAEA] text-[#8E3535] border border-[#E5B8B8]",
  },
  YELLOW: {
    hi: "ध्यान दें",
    en: "Watch",
    cls: "bg-[#FEF3C7] text-[#92400E] border border-[#F59E0B]/40",
  },
  GREEN: {
    hi: "ठीक है",
    en: "Healthy",
    cls: "bg-[#E6ECE8] text-[#2F483B] border border-[#C5D3CA]",
  },
};

export default function MaternalProfile({ beneficiary, wardLabel, onBack, backLabel = null }) {
  const { lang, tr } = useLang();
  if (!beneficiary) return null;

  const isPregnant = beneficiary.category === "PREGNANT_WOMAN";
  const categoryLabel = isPregnant
    ? tr("गर्भवती महिला", "Pregnant Woman")
    : tr("स्तनपान कराने वाली माता", "Lactating Mother");

  const avatarSrc = isPregnant
    ? "/illustrations/pregnant-woman.png"
    : "/illustrations/mother-infant.png";

  const tierInfo = TIER_BADGE[beneficiary.tier] || TIER_BADGE.GREEN;
  const displayName =
    lang === "hi" ? beneficiary.name_hi || beneficiary.name : beneficiary.name;
  const stageLabel =
    lang === "hi"
      ? beneficiary.gestation_or_postpartum_label_hi || beneficiary.gestation_or_postpartum_label
      : beneficiary.gestation_or_postpartum_label;
  const reasonText =
    lang === "hi" ? beneficiary.reason_hi || beneficiary.reason_en : beneficiary.reason_en;

  return (
    <section
      className="stack bg-[#FAF8F5] min-h-[70vh] pb-12"
      aria-labelledby="maternal-profile-title"
    >
      <div>
        <button
          type="button"
          className="secondary-btn inline-flex items-center gap-2"
          onClick={onBack}
        >
          <ArrowLeft size={18} aria-hidden="true" />
          <span>{backLabel || tr("लाभार्थी पर वापस", "Back to Beneficiaries")}</span>
        </button>
      </div>

      {/* Header Card */}
      <article className="rounded-2xl bg-[#F3EFEA] border border-[#E5DFD6] p-5 shadow-xs space-y-4">
        <div className="flex items-start gap-4">
          <span className="nk-avatar-illus shrink-0" aria-hidden="true">
            <img src={avatarSrc} alt="" />
          </span>
          <div className="flex-1 min-w-0 space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-bold bg-[#E6ECE8] text-[#2F483B] border border-[#C5D3CA]">
                {wardLabel || beneficiary.ward_id}
              </span>
              <span className="inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-bold bg-[#F3E8FA] text-[#5E3A73] border border-[#D8B4E2]">
                {categoryLabel}
              </span>
            </div>

            <h1
              id="maternal-profile-title"
              className="m-0 text-xl font-extrabold text-[#1C2522]"
            >
              {displayName}
            </h1>

            <p className="m-0 text-sm font-medium text-[#5C6662]">{stageLabel}</p>
          </div>
        </div>
      </article>

      {/* Status Card */}
      <article className="rounded-2xl bg-[#F3EFEA] border border-[#E5DFD6] p-5 shadow-xs space-y-3">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <h2 className="m-0 text-base font-extrabold text-[#1C2522] inline-flex items-center gap-2">
            <HeartHandshake size={18} color="#1E2925" aria-hidden="true" />
            <span>{tr("मातृ देखभाल स्थिति (ANC / PNC / THR)", "Maternal Care Status (ANC / PNC / THR)")}</span>
          </h2>
          <span className={`inline-flex items-center rounded-full px-3 py-1 text-xs font-bold ${tierInfo.cls}`}>
            {lang === "hi" ? tierInfo.hi : tierInfo.en}
          </span>
        </div>

        <p className="m-0 text-sm text-[#1C2522] leading-relaxed">{reasonText}</p>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
          <div className="rounded-xl bg-[#FAF8F5] border border-[#E5DFD6] p-3">
            <div className="text-[11px] font-bold uppercase tracking-wider text-[#5C6662]">
              {isPregnant ? tr("ANC जांच स्थिति", "ANC Checkup Status") : tr("PNC जांच स्थिति", "PNC Checkup Status")}
            </div>
            <div className="mt-1 text-sm font-bold text-[#1C2522]">
              {beneficiary.anc_pnc_status || tr("पंजीकृत", "Registered")}
            </div>
          </div>
          <div className="rounded-xl bg-[#FAF8F5] border border-[#E5DFD6] p-3">
            <div className="text-[11px] font-bold uppercase tracking-wider text-[#5C6662]">
              {tr("THR राशन स्थिति", "THR Ration Status")}
            </div>
            <div className="mt-1 text-sm font-bold text-[#1C2522]">
              {beneficiary.thr_status || tr("नियमित", "On Track")}
            </div>
          </div>
        </div>
      </article>

      {/* Phase 2 Preview Notice */}
      <article className="rounded-2xl bg-[#FAF8F5] border border-[#E5DFD6] p-4 space-y-2">
        <div className="flex items-center gap-2 text-sm font-bold text-[#1E2925]">
          <Sparkles size={16} aria-hidden="true" />
          <span>{tr("मातृ देखभाल मॉड्यूल (ANC / PNC / THR) — स्थिर पूर्वावलोकन", "Maternal Care Module (ANC / PNC / THR) — Static Preview")}</span>
        </div>
        <p className="m-0 text-xs text-[#5C6662] leading-relaxed">
          {tr(
            "मातृ देखभाल मॉड्यूल (ANC / PNC / THR) — स्थिर पूर्वावलोकन। पूर्ण मातृ दीर्घकालिक ट्रैकिंग चरण 2 (Phase 2) के लिए निर्धारित है।",
            "Maternal Care Module (ANC / PNC / THR) — Static Preview. Full maternal longitudinal tracking is scheduled for Phase 2.",
          )}
        </p>
        <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[#2F483B]">
          <ShieldCheck size={14} aria-hidden="true" />
          <span>
            {tr(
              "यह रिकॉर्ड बाल WHO/L0–L5 जोखिम स्कोरिंग से पूरी तरह अलग है।",
              "Isolated from child WHO / L0–L5 anthropometric scoring.",
            )}
          </span>
        </div>
      </article>
    </section>
  );
}
