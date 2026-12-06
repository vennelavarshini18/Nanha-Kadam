import { useState } from "react";
import { AlertTriangle, CheckCircle2, Copy, MessageCircle, Search, Sparkles, X } from "lucide-react";
import { useLang } from "../../lib/i18n.js";
import { sliceIsoDate } from "../../lib/riskEngine.js";
import { apiUrl, getAuthToken } from "../../lib/syncClient.js";

function buildLocalInvestigation(wardStat, evaluatedChildren = [], detailsMap = {}, questionHi = "", asof = "2026-10-15") {
  const asofStr = sliceIsoDate(asof) || "2026-10-15";
  const asofMonth = asofStr.slice(0, 7);
  const wardItems = evaluatedChildren.filter(
    (it) => !it.child.is_practice && it.child.ward_id === wardStat.wardId,
  );
  let totalMeas = 0;
  const digitCounts = {};
  let stockout = 0;
  let familyAbsent = 0;
  let diarrhoea = 0;
  let overlap = 0;

  for (const item of wardItems) {
    const det = detailsMap[item.child.child_id] || {};
    for (const m of det.measurements || []) {
      const dt = sliceIsoDate(m.date || m.measured_at);
      if (m.deleted_at || (dt && dt > asofStr)) continue;
      if (typeof m.weight_kg === "number") {
        totalMeas += 1;
        const d = Math.round(m.weight_kg * 10) % 10;
        digitCounts[d] = (digitCounts[d] || 0) + 1;
      }
    }
    for (const t of det.thr || []) {
      const period = String(t.period || "").slice(0, 7);
      if (t.deleted_at || (period && period > asofMonth)) continue;
      if (!t.collected) {
        if (t.miss_reason === "STOCKOUT") stockout += 1;
        else familyAbsent += 1;
      }
    }
    const illList = (det.illness || []).filter((i) => {
      const dt = sliceIsoDate(i.start || i.onset_date || i.date);
      return !i.deleted_at && (!dt || dt <= asofStr);
    });
    const hasDiar = illList.some((i) => String(i.type).toUpperCase() === "DIARRHOEA");
    diarrhoea += illList.filter((i) => String(i.type).toUpperCase() === "DIARRHOEA").length;
    if (hasDiar && item.risk.tier !== "GREEN") overlap += 1;
  }

  const maxDigit = Object.values(digitCounts).length ? Math.max(...Object.values(digitCounts)) : 0;
  const heapingPct = totalMeas > 0 ? Math.round((maxDigit / totalMeas) * 1000) / 10 : 0;
  const dqClean = heapingPct <= 40;

  const trace = [
    {
      step: 0,
      tool: "ward_summary",
      status: wardStat.clusterFlag ? "WARN" : "OK",
      observation: {
        active_children: wardStat.total,
        drift_n: wardStat.earlyDrift,
        drift_pct: wardStat.driftPct,
      },
    },
    {
      step: 1,
      tool: "dq_heaping_check",
      status: dqClean ? "OK" : "WARN",
      observation: { heaping_pct: heapingPct, dq_clean: dqClean },
    },
    {
      step: 2,
      tool: "thr_stockout_check",
      status: stockout > 0 ? "WARN" : "OK",
      observation: { stockout, family_absent: familyAbsent },
    },
    {
      step: 3,
      tool: "illness_trend",
      status: diarrhoea > 0 ? "WARN" : "OK",
      observation: { diarrhoea_cases: diarrhoea, drift_illness_overlap: overlap },
    },
  ];

  const hypotheses = [];
  if (stockout > 0) {
    hypotheses.push({
      cause: "THR_STOCKOUT",
      title_hi: `THR राशन स्टॉकआउट (${stockout} रिकॉर्ड)`,
      title_en: `THR Ration Stockout (${stockout} records)`,
      confidence: "HIGH",
    });
  }
  if (diarrhoea > 0) {
    hypotheses.push({
      cause: "ILLNESS_CLUSTER",
      title_hi: `दस्त/बीमारी जुड़ाव (${diarrhoea} मामले, ${overlap} प्रभावित बच्चे)`,
      title_en: `Diarrhoea/Illness overlap (${diarrhoea} logs, ${overlap} affected children)`,
      confidence: "HIGH",
    });
  }
  hypotheses.push({
    cause: "DATA_QUALITY",
    title_hi: dqClean ? `माप डेटा साफ है (हीपिंग ${heapingPct}%)` : `माप हीपिंग अधिक (${heapingPct}%)`,
    title_en: dqClean ? `Measurement quality clean (heaping ${heapingPct}%)` : `Heaping detected (${heapingPct}%)`,
    confidence: dqClean ? "LOW" : "HIGH",
  });

  const bmo_draft_hi = `आदरणीय चिकित्सा अधिकारी (BMO), ${wardStat.label} में ${wardStat.total} सक्रिय बच्चों में से ${wardStat.earlyDrift} (${wardStat.driftPct}%) में शुरुआती गिरावट का संभावित क्लस्टर संकेत मिला है। डेटा जांच सामान्य है (हीपिंग ${heapingPct}%), जबकि ${diarrhoea} दस्त मामले (${overlap} बच्चों में जुड़ाव) मिले हैं। कृपया स्वास्थ्य जांच शिविर हेतु सहयोग करें।`;
  const cdpo_draft_hi = `आदरणीय सीडीपीओ (CDPO), ${wardStat.label} में ${stockout} THR वितरण स्टॉकआउट के कारण रुके हैं (${familyAbsent} परिवार अनुपस्थित)। कृपया राशन आपूर्ति बहाल करें।`;

  return {
    ward_id: wardStat.wardId,
    trace,
    hypotheses,
    bmo_draft_hi,
    cdpo_draft_hi,
    answer_hi: questionHi
      ? `प्रश्न: ${questionHi}\n${wardStat.label} में ${wardStat.earlyDrift} बच्चों (${wardStat.driftPct}%) में गिरावट के पीछे ${stockout} THR स्टॉकआउट और ${diarrhoea} दस्त मामले प्रमुख कारण हैं।`
      : "",
    provider_used: "local-offline",
  };
}

export default function ClusterCopilotDrawer({
  open,
  wardStat,
  evaluatedChildren = [],
  detailsMap = {},
  session = null,
  asof = "2026-10-15",
  readOnly = false,
  onClose,
}) {
  const { lang, tr } = useLang();
  const [loading, setLoading] = useState(false);
  const [question, setQuestion] = useState("");
  const [result, setResult] = useState(null);
  const [bmoDraft, setBmoDraft] = useState("");
  const [cdpoDraft, setCdpoDraft] = useState("");
  const [copiedWhich, setCopiedWhich] = useState("");

  if (!open || !wardStat) return null;

  async function runInvestigate(customQuestion = "") {
    setLoading(true);
    try {
      let data = null;
      if (!readOnly && typeof navigator !== "undefined" && navigator.onLine) {
        const token = await getAuthToken(session || { scope: "MUKHYA_SEVIKA" });
        const endpoint = customQuestion.trim()
          ? apiUrl(`/api/v1/supervisor/clusters/${wardStat.wardId}/ask`)
          : apiUrl(`/api/v1/supervisor/clusters/${wardStat.wardId}/investigate`);
        if (token) {
          const resp = await fetch(endpoint, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${token}`,
            },
            body: customQuestion.trim() ? JSON.stringify({ question_hi: customQuestion.trim() }) : "{}",
          });
          if (resp.ok) data = await resp.json();
        }
      }
      if (!data) {
        data = buildLocalInvestigation(wardStat, evaluatedChildren, detailsMap, customQuestion.trim(), asof);
      }
      setResult(data);
      setBmoDraft(data.bmo_draft_hi || "");
      setCdpoDraft(data.cdpo_draft_hi || "");
    } catch {
      const fallback = buildLocalInvestigation(wardStat, evaluatedChildren, detailsMap, customQuestion.trim(), asof);
      setResult(fallback);
      setBmoDraft(fallback.bmo_draft_hi);
      setCdpoDraft(fallback.cdpo_draft_hi);
    } finally {
      setLoading(false);
    }
  }

  async function handleCopy(which, text) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedWhich(which);
      setTimeout(() => setCopiedWhich(""), 1800);
    } catch {
      // Ignore clipboard failure
    }
  }

  const traceLabel = (step) => {
    const obs = step.observation || {};
    if (step.tool === "dq_heaping_check") {
      return obs.dq_clean
        ? tr(`DQ हीपिंग: साफ ✓ (${obs.heaping_pct}%)`, `DQ Heaping: Clean ✓ (${obs.heaping_pct}%)`)
        : tr(`DQ हीपिंग: जांचें ⚠ (${obs.heaping_pct}%)`, `DQ Heaping: Check ⚠ (${obs.heaping_pct}%)`);
    }
    if (step.tool === "thr_stockout_check") {
      return tr(
        `THR स्टॉकआउट: ${obs.stockout ?? 0} ⚠`,
        `THR Stockout: ${obs.stockout ?? 0} ⚠`,
      );
    }
    if (step.tool === "illness_trend") {
      return tr(
        `दस्त जुड़ाव: ${obs.diarrhoea_cases ?? 0} मामले ⚠`,
        `Diarrhoea Overlap: ${obs.diarrhoea_cases ?? 0} cases ⚠`,
      );
    }
    return tr(
      `वार्ड सारांश: ${obs.drift_n ?? wardStat.earlyDrift} (${obs.drift_pct ?? wardStat.driftPct}%)`,
      `Ward Summary: ${obs.drift_n ?? wardStat.earlyDrift} (${obs.drift_pct ?? wardStat.driftPct}%)`,
    );
  };

  return (
    <div className="sheet-backdrop" role="dialog" aria-modal="true" aria-labelledby="copilot-title">
      <div
        className="sheet-panel stack"
        style={{ background: "#FAF8F5", maxHeight: "90vh", overflowY: "auto" }}
      >
        <div className="row-between">
          <div>
            <p className="muted" style={{ fontSize: "11px", fontWeight: 700, letterSpacing: "0.06em", textTransform: "uppercase" }}>
              {tr("क्लस्टर जांच सह-पायलट", "CLUSTER INVESTIGATOR COPILOT")}
            </p>
            <h2 id="copilot-title">
              {wardStat.label} · {wardStat.driftPct}%
            </h2>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label={tr("बंद करें", "Close")}>
            <X size={20} aria-hidden="true" />
          </button>
        </div>

        <form
          className="row-between"
          onSubmit={(e) => {
            e.preventDefault();
            runInvestigate(question);
          }}
          style={{ gap: "8px" }}
        >
          <input
            type="text"
            className="plain-input"
            style={{ flex: 1, background: "#F3EFEA" }}
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            placeholder={tr("पूछें: वार्ड 3 में जोखिम क्यों बढ़ा?", "Ask: Why did drift spike in Ward 3?")}
          />
          <button
            type="submit"
            className="primary-btn"
            disabled={loading}
            style={{ width: "auto", padding: "0 16px", background: "#1E2925", display: "inline-flex", alignItems: "center", gap: "6px" }}
          >
            <Search size={16} aria-hidden="true" />
            <span>{loading ? tr("जांच...", "Running...") : tr("जांचें", "Investigate")}</span>
          </button>
        </form>

        {!result && !loading && (
          <button
            type="button"
            className="secondary-btn"
            style={{ background: "#F3EFEA", border: "1px solid #E5DFD6", display: "inline-flex", alignItems: "center", justifyContent: "center", gap: "8px" }}
            onClick={() => runInvestigate("")}
          >
            <Sparkles size={16} aria-hidden="true" />
            <span>{tr("4-चरणीय स्वतः जांच चलाएँ", "Run 4-Step Auto Investigation")}</span>
          </button>
        )}

        {result && (
          <div className="stack">
            <div className="pill-row">
              {(result.trace || []).map((st, idx) => {
                const isWarn = st.status === "WARN" || st.tool !== "dq_heaping_check";
                return (
                  <span
                    key={idx}
                    className="info-pill"
                    style={{
                      background: st.tool === "dq_heaping_check" && st.observation?.dq_clean ? "#E6ECE8" : "#F3EFEA",
                      border: "1px solid #E5DFD6",
                      color: "#1E2925",
                    }}
                  >
                    {st.tool === "dq_heaping_check" && st.observation?.dq_clean ? (
                      <CheckCircle2 size={13} color="#3D6B52" aria-hidden="true" />
                    ) : isWarn ? (
                      <AlertTriangle size={13} color="#B88655" aria-hidden="true" />
                    ) : null}
                    <span>{traceLabel(st)}</span>
                  </span>
                );
              })}
            </div>

            {result.answer_hi && (
              <div className="card" style={{ background: "#F3EFEA", border: "1px solid #E5DFD6", boxShadow: "none" }}>
                <p className="reason-text" style={{ whiteSpace: "pre-line" }}>{result.answer_hi}</p>
              </div>
            )}

            <div className="stack">
              <strong>{tr("मुख्य निष्कर्ष", "Ranked Hypotheses")}</strong>
              {(result.hypotheses || []).map((h, idx) => (
                <div
                  key={idx}
                  className="timeline-row"
                  style={{ background: "#F3EFEA", border: "1px solid #E5DFD6", borderRadius: "12px", padding: "10px 12px" }}
                >
                  <strong>{lang === "en" ? h.title_en || h.title_hi : h.title_hi}</strong>
                </div>
              ))}
            </div>

            <div className="action-box stack" style={{ gap: "4px", background: "#F3EFEA" }}>
              <strong style={{ fontSize: "13px" }}>{tr("क्षेत्र जांच चेकलिस्ट (सबसे पहले क्या देखें):", "Field Verification Checklist (What to check first):")}</strong>
              <p className="muted" style={{ fontSize: "12.5px" }}>
                {tr(
                  "• पेयजल स्रोत और स्वच्छता • आंगनवाड़ी केंद्र में THR राशन आपूर्ति • हाल के दस्त/बुखार मामले • बाजार/घरेलू खाद्य उपलब्धता",
                  "• Drinking water source & hygiene • THR supply & stockouts • Recent diarrhoea/fever logs • Household food access",
                )}
              </p>
            </div>

            <div className="stack">
              <strong>{tr("BMO मसौदा (संपादन योग्य)", "BMO Draft (Editable)")}</strong>
              <textarea
                rows={3}
                className="plain-input"
                style={{ width: "100%", background: "#F3EFEA", border: "1px solid #E5DFD6", padding: "10px" }}
                value={bmoDraft}
                onChange={(e) => setBmoDraft(e.target.value)}
              />
              <div className="row-between">
                <button
                  type="button"
                  className="secondary-btn"
                  style={{ flex: 1, background: "#F3EFEA", border: "1px solid #E5DFD6" }}
                  onClick={() => handleCopy("bmo", bmoDraft)}
                >
                  <Copy size={15} aria-hidden="true" />{" "}
                  {copiedWhich === "bmo" ? tr("कॉपी हुआ", "Copied") : tr("BMO कॉपी करें", "Copy BMO")}
                </button>
                <a
                  href={`https://wa.me/?text=${encodeURIComponent(bmoDraft)}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="primary-btn"
                  style={{ flex: 1, background: "#1E2925", display: "inline-flex", alignItems: "center", justifyContent: "center", gap: "6px", textDecoration: "none" }}
                >
                  <MessageCircle size={15} aria-hidden="true" />
                  <span>{tr("WhatsApp भेजें", "Share WhatsApp")}</span>
                </a>
              </div>
            </div>

            {cdpoDraft && (
              <div className="stack">
                <strong>{tr("CDPO मसौदा (राशन आपूर्ति)", "CDPO Draft (Ration Supply)")}</strong>
                <textarea
                  rows={2}
                  className="plain-input"
                  style={{ width: "100%", background: "#F3EFEA", border: "1px solid #E5DFD6", padding: "10px" }}
                  value={cdpoDraft}
                  onChange={(e) => setCdpoDraft(e.target.value)}
                />
                <button
                  type="button"
                  className="secondary-btn"
                  style={{ background: "#F3EFEA", border: "1px solid #E5DFD6" }}
                  onClick={() => handleCopy("cdpo", cdpoDraft)}
                >
                  <Copy size={15} aria-hidden="true" />{" "}
                  {copiedWhich === "cdpo" ? tr("कॉपी हुआ", "Copied") : tr("CDPO संदेश कॉपी करें", "Copy CDPO Draft")}
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
