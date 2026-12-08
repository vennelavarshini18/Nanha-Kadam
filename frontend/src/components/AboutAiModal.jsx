import { useEffect, useState } from "react";
import { Cpu, Lock, ShieldCheck, X } from "lucide-react";
import { useLang } from "../lib/i18n.js";
import { apiUrl } from "../lib/syncClient.js";

const FALLBACK_ABOUT_AI = {
  layered_authority: {
    invariant: "final_tier >= L1_tier",
    summary:
      "WHO L1 clinical thresholds (SAM=RED, MAM=YELLOW) set the minimum tier. Later scoring can raise the tier. The browser and server use different risk evaluators.",
    layers: [
      "L0: Plausibility & duplicate checks (flags bad entries without blocking L1)",
      "L1: WHO Child Growth Standards floor (SAM=RED, MAM=YELLOW — never lowered)",
      "L2: Drift & vulnerability rules (flatline, illness, missed THR/vaccines — raise-only)",
      "L3: Compact 30/60-day model in the browser. The server uses a rule-based score.",
      "LLM: Non-diagnostic Hindi communication & supervisor brief only",
    ],
  },
  llm_gateway: {
    provider_order: ["gemini", "groq"],
    providers: [
      { name: "gemini", configured: false, model: "gemini-2.0-flash", breaker_open: false, recent_failures: 0 },
      { name: "groq", configured: false, model: "llama-3.1-8b-instant", breaker_open: false, recent_failures: 0 },
    ],
    timeouts: { voice: 6.0, polish: 10.0, cluster_agent: 10.0, poochhiye_qa: 10.0 },
    fallback_mode: "deterministic_hindi_template",
  },
  redacted_payload_preview: {
    pii_stripped: true,
    never_sent: ["child_name", "mother_name", "phone", "aadhaar", "gps", "photos"],
    sample_request: {
      child_ref: "anon_c_042",
      age_months: 19,
      sex: "F",
      l1_tier: "YELLOW",
      final_tier: "YELLOW",
      z_wfh: -2.18,
      muac_cm: 12.1,
      reason_codes: ["WHO_MAM_WHZ", "DIARRHOEA_14D"],
      guideline_ids: ["POSHAN_MAM_01", "IYCF_SICK_03"],
    },
  },
  model_card: {
    data_notice: "Illustrative, synthetic data",
    eval_report: {
      cohort: "shifted_test",
      test_rows: 12000,
      lgbm_30d: { roc_auc: 0.9911, pr_auc: 0.9706, recall: 0.9542, precision: 0.8117 },
      lgbm_60d: { roc_auc: 0.9866, pr_auc: 0.9611, recall: 0.9314, precision: 0.8207 },
      who_baseline: { recall_30d: 0.8862, precision_30d: 0.9178, recall_60d: 0.8144, precision_60d: 0.9418 },
      lead_time_gained: { mean_weeks: 3.25, median_weeks: 0.0, children_evaluated: 388 },
      fairness_recall_30d: { by_sex: { F: 0.9543, M: 0.9541 }, ward_min: 0.902, ward_max: 0.9759 },
      missed_cases: {
        missed_30d_rows: 68,
        total_30d_positive_rows: 2205,
        by_archetype: { sudden_acute: 32, early_drift: 14 },
      },
      ablation_table: [
        { stage: "L1 WHO Only", recall_30d: 0.8862, precision_30d: 0.9178, recall_60d: 0.8144, precision_60d: 0.9418, flagged_pct: 17.74 },
        { stage: "L1 + L2 Drift Rules", recall_30d: 0.9796, precision_30d: 0.2433, recall_60d: 0.9679, precision_60d: 0.2684, flagged_pct: 73.99 },
        { stage: "L1 + L2 + L3 Calibrated LightGBM", recall_30d: 0.9946, precision_30d: 0.2435, recall_60d: 0.9903, precision_60d: 0.2707, flagged_pct: 75.04 },
      ],
    },
  },
};

function fmtPct(val) {
  if (val == null || Number.isNaN(Number(val))) return "-";
  return `${(Number(val) * 100).toFixed(1)}%`;
}

export default function AboutAiModal({ open, onClose }) {
  const { tr } = useLang();
  const [data, setData] = useState(FALLBACK_ABOUT_AI);
  const [sourceMode, setSourceMode] = useState("snapshot");

  useEffect(() => {
    if (!open) return;
    let active = true;
    fetch(apiUrl("/api/v1/about/ai"))
      .then((res) => (res.ok ? res.json() : null))
      .then((json) => {
        if (!active || !json) return;
        setData(json);
        setSourceMode("live");
      })
      .catch(() => {
        if (active) setSourceMode("snapshot");
      });
    return () => {
      active = false;
    };
  }, [open]);

  if (!open) return null;

  const la = data.layered_authority || FALLBACK_ABOUT_AI.layered_authority;
  const gw = data.llm_gateway || FALLBACK_ABOUT_AI.llm_gateway;
  const redacted = data.redacted_payload_preview || FALLBACK_ABOUT_AI.redacted_payload_preview;
  const card = data.model_card || FALLBACK_ABOUT_AI.model_card;
  const evalReport = card.eval_report || FALLBACK_ABOUT_AI.model_card.eval_report;
  const ablation = Array.isArray(evalReport.ablation_table) ? evalReport.ablation_table : [];
  const fairness = evalReport.fairness_recall_30d || {};
  const missed = evalReport.missed_cases || {};

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={tr("AI पारदर्शिता और मॉडल कार्ड", "AI Transparency & Model Card")}
    >
      <div className="modal-sheet bg-[#FAF8F5] border border-[#E5DFD6] p-0 flex flex-col max-h-[88vh] overflow-hidden max-w-xl w-full">
        <div className="flex items-center justify-between px-5 py-4 border-b border-[#E5DFD6] bg-[#FDF8F3] shrink-0">
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="m-0 text-lg font-extrabold text-[#1C2522]">
                {tr("AI पारदर्शिता और मॉडल कार्ड", "AI Transparency & Model Card")}
              </h2>
              <span className="inline-flex items-center rounded-full px-2.5 py-0.5 text-[11px] font-bold bg-[#FEF3C7] text-[#92400E] border border-[#F59E0B]/40">
                {card.data_notice || "Illustrative, synthetic data"}
              </span>
            </div>
            <p className="m-0 mt-1 text-xs text-[#6B705C]">
              {sourceMode === "live"
                ? tr("लाइव सर्वर टेलीमेट्री (/api/v1/about/ai)", "Live backend telemetry (/api/v1/about/ai)")
                : tr("ऑफ़लाइन मॉडल कार्ड स्नैपशॉट", "Offline bundled model card snapshot")}
            </p>
          </div>
          <button
            type="button"
            className="icon-btn"
            aria-label={tr("बंद करें", "Close")}
            onClick={onClose}
          >
            <X size={20} />
          </button>
        </div>

        <div className="p-5 overflow-y-auto space-y-4">
          {/* 1. Layered Authority Invariant */}
          <section className="rounded-2xl border border-[#C5D3CA] bg-[#E6ECE8] p-4 space-y-2">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <span className="inline-flex items-center gap-1.5 text-sm font-extrabold text-[#2F483B]">
                <ShieldCheck size={17} aria-hidden="true" />
                {tr("लेयर्ड अथॉरिटी नियम", "Layered Authority Invariant")}
              </span>
              <code className="rounded-lg bg-[#FDF8F3] px-2.5 py-1 text-xs font-bold text-[#1C2522] border border-[#C5D3CA]">
                {la.invariant || "final_tier >= L1_tier"}
              </code>
            </div>
            <p className="m-0 text-xs leading-relaxed text-[#2F483B]">{la.summary}</p>
            <ul className="m-0 pl-4 space-y-1 text-xs text-[#2F483B]">
              {(la.layers || []).map((layer) => (
                <li key={layer}>{layer}</li>
              ))}
            </ul>
          </section>

          {/* 2. Live LLM Gateway Status */}
          <section className="rounded-2xl border border-[#E5DFD6] bg-[#F3EFEA] p-4 space-y-2.5">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <span className="inline-flex items-center gap-1.5 text-sm font-extrabold text-[#1C2522]">
                <Cpu size={16} aria-hidden="true" />
                {tr("लाइव LLM गेटवे स्थिति", "Live LLM Gateway Status")}
              </span>
              <span className="text-xs font-semibold text-[#5C6662]">
                {tr("क्रम:", "Order:")} {(gw.provider_order || []).join(" → ") || "none"}
              </span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {(gw.providers || []).map((p) => (
                <div
                  key={p.name}
                  className="rounded-xl border border-[#E5DFD6] bg-[#FAF8F5] px-3 py-2 flex items-center justify-between gap-2"
                >
                  <div>
                    <div className="text-xs font-bold uppercase text-[#1C2522]">{p.name}</div>
                    <div className="text-[11px] text-[#5C6662]">{p.model}</div>
                  </div>
                  <div className="text-right">
                    <span
                      className={`inline-block rounded-full px-2 py-0.5 text-[10px] font-bold ${
                        p.breaker_open
                          ? "bg-[#FBEAEA] text-[#8E3535]"
                          : p.configured
                            ? "bg-[#E6ECE8] text-[#2F483B]"
                            : "bg-[#EFECE6] text-[#5C6662]"
                      }`}
                    >
                      {p.breaker_open
                        ? tr("ब्रेकर खुला", "Breaker Open")
                        : p.configured
                          ? tr("सक्रिय", "Configured")
                          : tr("कुंजी नहीं", "Unconfigured")}
                    </span>
                    <div className="text-[10px] text-[#6B705C] mt-0.5">
                      {tr("विफलताएँ:", "Failures:")} {p.recent_failures ?? 0}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </section>

          {/* 3. Redacted "What We Send to AI" Preview */}
          <section className="rounded-2xl border border-[#E5DFD6] bg-[#F3EFEA] p-4 space-y-2">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <span className="inline-flex items-center gap-1.5 text-sm font-extrabold text-[#1C2522]">
                <Lock size={15} aria-hidden="true" />
                {tr("AI को क्या भेजा जाता है (PII रहित)", "What We Send to AI (Redacted)")}
              </span>
              <span className="text-[11px] font-bold text-[#2F483B]">
                {tr("नाम, आधार, फ़ोन, फ़ोटो कभी नहीं", "Zero names, Aadhaar, phone, photos")}
              </span>
            </div>
            <pre className="m-0 rounded-xl bg-[#1E2925] text-[#FAF8F5] p-3 text-[11px] leading-relaxed overflow-x-auto">
              {JSON.stringify(redacted.sample_request, null, 2)}
            </pre>
          </section>

          {/* 4. Model Card: WHO vs Nanha Kadam & Ablation Table */}
          <section className="rounded-2xl border border-[#E5DFD6] bg-[#F3EFEA] p-4 space-y-3">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <h3 className="m-0 text-sm font-extrabold text-[#1C2522]">
                {tr("मॉडल कार्ड और एब्लेशन तुलना", "Model Card & Ablation Table")}
              </h3>
              <span className="text-xs text-[#5C6662]">
                {evalReport.cohort || "shifted_test"} · n={evalReport.test_rows ?? 12000}
              </span>
            </div>

            <div className="grid grid-cols-3 gap-2 text-center">
              <div className="rounded-xl bg-[#FAF8F5] border border-[#E5DFD6] p-2.5">
                <div className="text-[11px] text-[#5C6662]">{tr("WHO 30d रिकॉल", "WHO 30d Recall")}</div>
                <div className="text-base font-extrabold text-[#1C2522]">
                  {fmtPct(evalReport.who_baseline?.recall_30d)}
                </div>
              </div>
              <div className="rounded-xl bg-[#FAF8F5] border border-[#E5DFD6] p-2.5">
                <div className="text-[11px] text-[#5C6662]">{tr("LightGBM 30d रिकॉल", "LightGBM 30d Recall")}</div>
                <div className="text-base font-extrabold text-[#2F483B]">
                  {fmtPct(evalReport.lgbm_30d?.recall)}
                </div>
              </div>
              <div className="rounded-xl bg-[#FAF8F5] border border-[#E5DFD6] p-2.5">
                <div className="text-[11px] text-[#5C6662]">{tr("अतिरिक्त समय", "Lead Time Gained")}</div>
                <div className="text-base font-extrabold text-[#5E3A73]">
                  +{evalReport.lead_time_gained?.mean_weeks ?? 3.25} {tr("सप्ताह", "wks")}
                </div>
              </div>
            </div>

            {ablation.length > 0 && (
              <div className="overflow-x-auto rounded-xl border border-[#E5DFD6] bg-[#FAF8F5]">
                <table className="w-full text-left text-xs border-collapse">
                  <thead>
                    <tr className="border-b border-[#E5DFD6] text-[#5C6662]">
                      <th className="py-2 px-2.5 font-bold">{tr("चरण", "Stage")}</th>
                      <th className="py-2 px-2 font-bold">30d Rec</th>
                      <th className="py-2 px-2 font-bold">30d Prec</th>
                      <th className="py-2 px-2 font-bold">60d Rec</th>
                      <th className="py-2 px-2 font-bold">Flagged</th>
                    </tr>
                  </thead>
                  <tbody>
                    {ablation.map((row) => (
                      <tr key={row.stage} className="border-b last:border-b-0 border-[#E5DFD6] text-[#1C2522]">
                        <td className="py-2 px-2.5 font-semibold">{row.stage}</td>
                        <td className="py-2 px-2">{fmtPct(row.recall_30d)}</td>
                        <td className="py-2 px-2">{fmtPct(row.precision_30d)}</td>
                        <td className="py-2 px-2">{fmtPct(row.recall_60d)}</td>
                        <td className="py-2 px-2">{row.flagged_pct}%</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
              <div className="rounded-xl bg-[#FAF8F5] border border-[#E5DFD6] p-2.5">
                <div className="font-bold text-[#1C2522] mb-1">
                  {tr("निष्पक्षता (30d रिकॉल)", "Fairness (30d Recall)")}
                </div>
                <div className="text-[#5C6662]">
                  F: {fmtPct(fairness.by_sex?.F)} · M: {fmtPct(fairness.by_sex?.M)}
                </div>
                <div className="text-[#5C6662]">
                  {tr("वार्ड सीमा:", "Ward range:")} {fmtPct(fairness.ward_min)} – {fmtPct(fairness.ward_max)}
                </div>
              </div>
              <div className="rounded-xl bg-[#FAF8F5] border border-[#E5DFD6] p-2.5">
                <div className="font-bold text-[#1C2522] mb-1">
                  {tr("सीमाएँ (अचानक तीव्र मामले)", "Honest Misses (Sudden Acute)")}
                </div>
                <div className="text-[#5C6662]">
                  {tr("छूटे मामले:", "Missed:")} {missed.missed_30d_rows ?? 68} / {missed.total_30d_positive_rows ?? 2205}
                </div>
                <div className="text-[#5C6662]">
                  {tr("अचानक तीव्र (sudden_acute):", "Sudden acute:")} {missed.by_archetype?.sudden_acute ?? 32}
                </div>
              </div>
            </div>
          </section>
        </div>

        <div className="px-5 py-3 border-t border-[#E5DFD6] bg-[#FDF8F3] shrink-0">
          <button
            type="button"
            className="w-full py-2.5 rounded-xl bg-[#1E2925] text-[#FAF8F5] font-bold text-sm hover:opacity-95 transition-opacity"
            onClick={onClose}
          >
            {tr("बंद करें", "Close")}
          </button>
        </div>
      </div>
    </div>
  );
}
