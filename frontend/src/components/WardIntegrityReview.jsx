import { useEffect, useState } from "react";
import { useLang } from "../lib/i18n.js";
import { apiUrl, getAuthToken } from "../lib/syncClient.js";
import "./dataIntegrity.css";

function AlertEvidence({ alert, lang, tr }) {
  const evidence = alert.evidence;
  if (alert.code === "RAPID_ENTRY_ANOMALY") {
    const localTime = new Intl.DateTimeFormat(lang === "hi" ? "hi-IN" : "en-IN", {
      timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit", second: "2-digit",
    });
    const day = new Intl.DateTimeFormat(lang === "hi" ? "hi-IN" : "en-IN", {
      timeZone: "Asia/Kolkata", day: "numeric", month: "short",
    });
    return (
      <p className="muted">
        {day.format(new Date(evidence.start))} · {localTime.format(new Date(evidence.start))}
        {" – "}{localTime.format(new Date(evidence.end))} · {evidence.child_count} {tr("बच्चे", "children")}
      </p>
    );
  }
  if (alert.code === "LOW_VARIANCE_FABRICATION") {
    return <p className="muted">{tr(
      `${evidence.eligible_children} में से ${evidence.matching_children} बच्चों में हर महीने +${evidence.weight_increment_kg} किग्रा`,
      `${evidence.matching_children} of ${evidence.eligible_children} children gained +${evidence.weight_increment_kg} kg each month`,
    )}</p>;
  }
  return (
    <p className="muted">
      {tr(`${evidence.distributed_packets} पैकेट वितरित`, `${evidence.distributed_packets} packets distributed`)}
      {evidence.allocated_packets != null && tr(
        ` · ${evidence.allocated_packets} पैकेट उपलब्ध`, ` · ${evidence.allocated_packets} packets available`,
      )}
      {evidence.open_stockout && tr(" · स्टॉक की कमी की रिपोर्ट खुली है", " · Stockout report is open")}
    </p>
  );
}

function SpotCheckSample({ children, readOnly, onSelectChild }) {
  const { lang, tr } = useLang();
  const [outcomes, setOutcomes] = useState({});
  const formatDate = new Intl.DateTimeFormat(lang === "hi" ? "hi-IN" : "en-IN", {
    timeZone: "UTC", day: "numeric", month: "short", year: "numeric",
  });
  return (
    <section className="integrity-card stack">
      <h3>{tr("मासिक नमूना जाँच (3 बच्चे)", "Monthly Spot-Check Sample (3 Children)")}</h3>
      {!readOnly && <p className="muted">{tr(
        "नीचे दिए विकल्प केवल डेमो के लिए हैं। असली माप रिकॉर्ड में दर्ज करें।",
        "Use the buttons to preview a verification outcome. Record actual readings in the child’s chart.",
      )}</p>}
      {children.length < 3 && <p className="muted">{tr(
        "इस वार्ड में तीन से कम सक्रिय बच्चों के दर्ज माप उपलब्ध हैं।",
        "Fewer than three active children in this ward have a recorded measurement.",
      )}</p>}
      <div className="integrity-sample-grid">
        {children.map((child) => {
          const outcome = outcomes[child.child_id];
          const name = lang === "hi" ? child.name_hi || child.name : child.name;
          const setOutcome = (value) => setOutcomes((previous) => ({ ...previous, [child.child_id]: value }));
          return (
            <article className="integrity-sample stack" key={child.child_id}>
              {onSelectChild ? (
                <button type="button" className="integrity-child-link" onClick={() => onSelectChild(child.child_id)}>
                  {name}
                </button>
              ) : <strong>{name}</strong>}
              <p className="muted">
                {child.age_months} {tr("माह", "mo")} · {tr("दर्ज वजन", "AWW-recorded weight")} {child.last_weight_kg} {tr("किग्रा", "kg")}
                <br />{formatDate.format(new Date(child.last_measured_date))}
              </p>
              <p>{tr(child.selection_reason_hi, child.selection_reason_en)}</p>
              {!readOnly && <div className="integrity-actions">
                <button className="integrity-button" type="button" aria-pressed={outcome === "verified"}
                  onClick={() => setOutcome("verified")}>{tr("✓ तराज़ू की जाँच हुई", "✓ Scale Verified")}</button>
                <button className="integrity-button integrity-button--secondary" type="button"
                  aria-pressed={outcome === "discrepancy"} onClick={() => setOutcome("discrepancy")}>
                  {tr("⚠ अंतर (>0.4 किग्रा)", "⚠ Discrepancy (>0.4 kg)")}
                </button>
              </div>}
              <div role="status">
                {outcome === "verified" && <span className="integrity-pill integrity-pill--sage">
                  {tr("डेमो · ±0.3 किग्रा के भीतर सत्यापित", "Demo · Verified within ±0.3 kg")}
                </span>}
                {outcome === "discrepancy" && <span className="integrity-pill integrity-pill--crimson">
                  {tr("डेमो · पर्यवेक्षक के माप पर लॉक", "Demo · Locked to Supervisor Reading")}
                </span>}
              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
}

export default function WardIntegrityReview({ wardId, asof, session, readOnly, onSelectChild }) {
  const { lang, tr } = useLang();
  const [revision, setRevision] = useState(0);
  const [response, setResponse] = useState(null);
  const requestKey = `${wardId}/${asof}/${revision}`;
  const result = response?.key === requestKey ? response : null;

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const token = await getAuthToken(session || { scope: "MUKHYA_SEVIKA" });
        const response = await fetch(apiUrl(
          `/api/v1/supervisor/wards/${encodeURIComponent(wardId)}/spot-checks?asof=${encodeURIComponent(asof)}`,
        ), { headers: { Authorization: `Bearer ${token}` }, signal: controller.signal });
        if (!response.ok) throw new Error("Ward review unavailable");
        const data = await response.json();
        if (!controller.signal.aborted) setResponse({ key: requestKey, data });
      } catch {
        if (!controller.signal.aborted) setResponse({ key: requestKey, error: true });
      }
    }
    load();
    return () => controller.abort();
  }, [asof, requestKey, session, wardId]);

  return (
    <>
      <section className="integrity-card stack">
        <div className="integrity-heading">
          <h3>{tr("वार्ड रिकॉर्ड की पुष्टि", "Ward Data-Quality Findings")}</h3>
          <button type="button" className="integrity-button integrity-button--secondary"
            disabled={!result} onClick={() => setRevision((value) => value + 1)}>
            {tr("फिर से लोड करें", "Refresh")}
          </button>
        </div>
        {!result && <p role="status">{tr("वार्ड रिकॉर्ड लोड हो रहे हैं…", "Loading ward records…")}</p>}
        {result?.error && <p role="status">{tr(
          "वार्ड की जाँच अभी उपलब्ध नहीं है। सर्वर से जुड़कर फिर कोशिश करें।",
          "Ward verification is unavailable. Reconnect to the server and refresh.",
        )}</p>}
        {result?.data && (
          result.data.alerts.length ? (
            <ul className="integrity-findings">
              {result.data.alerts.map((alert) => (
                <li className="integrity-finding" key={`${alert.code}/${alert.evidence.worker_id || ""}/${alert.evidence.start || ""}`}>
                  <span className={`integrity-pill integrity-pill--${alert.code === "THR_MASS_BALANCE_MISMATCH" ? "crimson" : "sand"}`}>
                    {tr("रिकॉर्ड जाँचें", "Check records")}
                  </span>
                  <strong>{tr(alert.message_hi, alert.message_en)}</strong>
                  <AlertEvidence {...{ alert, lang, tr }} />
                </li>
              ))}
            </ul>
          ) : <p>{tr("उपलब्ध रिकॉर्ड में कोई असामान्य पैटर्न नहीं मिला।", "No anomalies found in the available records.")}</p>
        )}
      </section>
      {result?.data && <SpotCheckSample key={`${wardId}/${asof.slice(0, 7)}`}
        children={result.data.spot_checks} {...{ readOnly, onSelectChild }} />}
    </>
  );
}
