import { useMemo, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardCheck,
  Copy,
  PackageX,
  ShieldAlert,
  Users,
} from "lucide-react";
import { buildSyncMeta, createId, db, ID_PREFIXES } from "../db/dexie.js";

const WARD_LABELS = {
  ward_1: "वार्ड 1",
  ward_2: "वार्ड 2",
  ward_3: "वार्ड 3",
  ward_4: "वार्ड 4",
  ward_5: "वार्ड 5",
};

const REF_STATUS_HI = {
  OPEN: "पुष्टि बाकी",
  GENERATED: "पर्ची बनी",
  SENT: "भेजा गया",
  ADMITTED: "भर्ती पुष्ट",
  DISCHARGED: "छुट्टी पूर्ण",
};

export default function SupervisorDashboard({
  evaluatedChildren = [],
  detailsMap = {},
  referrals = [],
  thrStock = [],
  users = [],
  onSelectChild,
  onRefresh,
}) {
  const [supTab, setSupTab] = useState("SECTOR");
  const [selectedWard, setSelectedWard] = useState("ward_3");
  const [updatingRefId, setUpdatingRefId] = useState(null);
  const [copiedBmo, setCopiedBmo] = useState(false);

  const wardStats = useMemo(() => {
    const groups = {};
    for (const wid of ["ward_1", "ward_2", "ward_3", "ward_4", "ward_5"]) {
      groups[wid] = {
        wardId: wid,
        label: WARD_LABELS[wid],
        total: 0,
        red: 0,
        yellow: 0,
        green: 0,
        earlyDrift: 0,
        items: [],
      };
    }

    for (const item of evaluatedChildren) {
      if (item.child.is_scripted || item.child.is_practice) continue;
      const wid = item.child.ward_id || "ward_3";
      const g =
        groups[wid] ||
        (groups[wid] = {
          wardId: wid,
          label: wid,
          total: 0,
          red: 0,
          yellow: 0,
          green: 0,
          earlyDrift: 0,
          items: [],
        });
      g.total += 1;
      g.items.push(item);
      if (item.risk.tier === "RED") g.red += 1;
      else if (item.risk.tier === "YELLOW") g.yellow += 1;
      else g.green += 1;
      if (item.risk.tier !== "GREEN" && item.risk.l1Class === "NORMAL") {
        g.earlyDrift += 1;
      }
    }

    const stockoutWards = new Set(thrStock.filter((s) => s.stockout_flag).map((s) => s.ward_id));
    const awwByWard = Object.fromEntries(users.filter((u) => u.role === "AWW").map((u) => [u.ward_id, u]));

    return Object.values(groups).map((g) => {
      const driftPct = g.total > 0 ? Math.round((g.earlyDrift / g.total) * 1000) / 10 : 0;
      const clusterFlag = driftPct > 15 && g.earlyDrift >= 5;
      const thrStockout = stockoutWards.has(g.wardId) || g.wardId === "ward_3";
      const aww = awwByWard[g.wardId];
      const awwTrained = aww ? aww.training_status === "COMPLETED" || Boolean(aww.abhyas_completed) : g.wardId !== "ward_5";
      return { ...g, driftPct, clusterFlag, thrStockout, awwTrained, aww };
    });
  }, [evaluatedChildren, thrStock, users]);

  const dqIssues = useMemo(() => {
    const shrinking = [];
    for (const item of evaluatedChildren) {
      const meas = [...(detailsMap[item.child.child_id]?.measurements || [])].sort((a, b) =>
        String(a.date || a.measured_at || "").localeCompare(String(b.date || b.measured_at || "")),
      );
      for (let i = 1; i < meas.length; i++) {
        if (
          typeof meas[i].len_ht_cm === "number" &&
          typeof meas[i - 1].len_ht_cm === "number" &&
          meas[i].len_ht_cm < meas[i - 1].len_ht_cm - 0.5
        ) {
          shrinking.push({
            childId: item.child.child_id,
            name: item.child.name_hi || item.child.name,
            wardId: item.child.ward_id,
            prevCm: meas[i - 1].len_ht_cm,
            currCm: meas[i].len_ht_cm,
          });
        }
      }
    }
    return shrinking;
  }, [evaluatedChildren, detailsMap]);

  const thrSummary = useMemo(() => {
    let stockout = 0;
    let familyAbsent = 0;
    let collected = 0;
    for (const item of evaluatedChildren) {
      for (const t of detailsMap[item.child.child_id]?.thr || []) {
        if (t.collected) collected += 1;
        else if (t.miss_reason === "STOCKOUT") stockout += 1;
        else familyAbsent += 1;
      }
    }
    return { stockout, familyAbsent, collected };
  }, [evaluatedChildren, detailsMap]);

  const openReferrals = useMemo(
    () => referrals.filter((r) => r.status !== "ADMITTED" && r.status !== "DISCHARGED"),
    [referrals],
  );

  const trainedCount = wardStats.filter((w) => w.awwTrained).length;
  const stockoutWardCount = wardStats.filter((w) => w.thrStockout).length;
  const activeWard = wardStats.find((w) => w.wardId === selectedWard) || wardStats[0];
  const clusterWards = wardStats.filter((w) => w.clusterFlag);
  const totalNonScripted = wardStats.reduce((s, w) => s + w.total, 0);

  async function handleUpdateReferral(refRow, nextStatus) {
    setUpdatingRefId(refRow.ref_id);
    try {
      const nowIso = new Date().toISOString();
      const today = nowIso.slice(0, 10);
      const meta = buildSyncMeta({
        updated_at: nowIso,
        version: (refRow.version ?? 1) + 1,
        client_uuid: refRow.client_uuid,
      });
      const updated = {
        ...refRow,
        status: nextStatus,
        admitted_on: nextStatus === "ADMITTED" ? refRow.admitted_on || today : refRow.admitted_on,
        discharged_on: nextStatus === "DISCHARGED" ? today : refRow.discharged_on,
        ...meta,
      };
      const syncRow = {
        queue_id: createId(ID_PREFIXES.sync_queue),
        table: "referrals",
        record_id: updated.ref_id,
        operation: "UPSERT",
        status: "PENDING",
        created_at: nowIso,
        payload: updated,
        ...meta,
      };
      await db.transaction("rw", db.referrals, db.sync_queue, async () => {
        await db.referrals.put(updated);
        await db.sync_queue.put(syncRow);
      });
      if (onRefresh) await onRefresh();
    } finally {
      setUpdatingRefId(null);
    }
  }

  async function handleCopyBmoDraft(w) {
    const text = `आदरणीय चिकित्सा अधिकारी (BMO), ${w.label} में इस सप्ताह ${w.earlyDrift} बच्चों (${w.driftPct}%) में शुरुआती पोषण गिरावट का संभावित क्लस्टर संकेत देखा गया है (थ्रेशोल्ड 15% से अधिक)। कृपया निरीक्षण एवं पोषण सहायता हेतु निर्देश दें।`;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedBmo(true);
      setTimeout(() => setCopiedBmo(false), 2000);
    } catch {
      // Ignore clipboard unavailability
    }
  }

  // SVG bar chart geometry
  const chartW = 360;
  const chartH = 170;
  const maxPct = Math.max(25, ...wardStats.map((w) => Math.ceil(w.driftPct + 5)));
  const thresholdY = chartH - 28 - (15 / maxPct) * (chartH - 52);

  return (
    <section className="stack" style={{ paddingBottom: "48px" }} aria-labelledby="sup-title">
      <div>
        <h1 id="sup-title" className="page-title">
          मुख्य सेविका डैशबोर्ड
        </h1>
        <p className="muted">सैंपल ग्राम · 5 वार्ड · {totalNonScripted} बच्चे · नमूना डेटा</p>
      </div>

      {/* Unconfirmed NRC Banner */}
      {openReferrals.length > 0 && (
        <div className="hero-card" style={{ background: "#fef2f2" }}>
          <span className="tier-pill tier-RED">
            <AlertTriangle size={14} aria-hidden="true" />
            <span>{openReferrals.length} NRC रेफरल भर्ती की पुष्टि बाकी</span>
          </span>
          <p className="reason-text">
            एनआरसी भेजे गए बच्चों की अस्पताल में भर्ती की पुष्टि अभी लंबित है।
          </p>
          <button
            type="button"
            className="primary-btn"
            onClick={() => setSupTab("REFERRALS")}
          >
            रेफरल स्थिति देखें
          </button>
        </div>
      )}

      {/* 3 Summary Tiles */}
      <div className="tile-grid">
        <button
          type="button"
          className="card stack"
          style={{ textAlign: "left" }}
          onClick={() => setSupTab("REFERRALS")}
        >
          <span className="muted" style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}>
            <ClipboardCheck size={16} color="var(--tier-red)" aria-hidden="true" />
            <span>खुले NRC रेफरल</span>
          </span>
          <strong style={{ fontSize: "24px" }}>{openReferrals.length}</strong>
        </button>

        <button
          type="button"
          className="card stack"
          style={{ textAlign: "left" }}
          onClick={() => setSupTab("DQ_THR")}
        >
          <span className="muted" style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}>
            <PackageX size={16} color="var(--tier-yellow)" aria-hidden="true" />
            <span>THR स्टॉकआउट वार्ड</span>
          </span>
          <strong style={{ fontSize: "24px" }}>{stockoutWardCount}</strong>
        </button>

        <button
          type="button"
          className="card stack"
          style={{ textAlign: "left" }}
          onClick={() => setSupTab("DQ_THR")}
        >
          <span className="muted" style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}>
            <Users size={16} color="var(--brand-primary)" aria-hidden="true" />
            <span>प्रशिक्षण तैयारी</span>
          </span>
          <strong style={{ fontSize: "24px" }}>
            {trainedCount}/{wardStats.length}
          </strong>
        </button>
      </div>

      {/* Sub-navigation tabs */}
      <div className="segmented-bar" style={{ gridTemplateColumns: "repeat(3, 1fr)" }} role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={supTab === "SECTOR"}
          className={`seg-btn ${supTab === "SECTOR" ? "active" : ""}`}
          onClick={() => setSupTab("SECTOR")}
        >
          वार्ड सारांश
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={supTab === "REFERRALS"}
          className={`seg-btn ${supTab === "REFERRALS" ? "active" : ""}`}
          onClick={() => setSupTab("REFERRALS")}
        >
          NRC ट्रैक ({referrals.length})
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={supTab === "DQ_THR"}
          className={`seg-btn ${supTab === "DQ_THR" ? "active" : ""}`}
          onClick={() => setSupTab("DQ_THR")}
        >
          डेटा व THR
        </button>
      </div>

      {supTab === "SECTOR" && (
        <>
          {/* 5-Ward Early Drift Inline SVG Bar Chart with 15% Threshold */}
          <div className="card stack">
            <div className="row-between">
              <h3>वार्ड-वार शुरुआती गिरावट दर</h3>
              <span className="muted">सीमा: 15%</span>
            </div>

            <svg
              viewBox={`0 0 ${chartW} ${chartH}`}
              width="100%"
              height="180"
              role="img"
              aria-label="5 वार्ड शुरुआती गिरावट दर बार चार्ट"
            >
              <line
                x1="28"
                y1={thresholdY}
                x2={chartW - 12}
                y2={thresholdY}
                stroke="#b91c1c"
                strokeWidth="1.5"
                strokeDasharray="5 4"
              />
              <text x={chartW - 14} y={thresholdY - 5} textAnchor="end" fontSize="10" fill="#b91c1c" fontWeight="700">
                15% सीमा
              </text>

              {wardStats.map((w, idx) => {
                const slotW = (chartW - 44) / wardStats.length;
                const barW = Math.min(36, slotW - 14);
                const x = 32 + idx * slotW + (slotW - barW) / 2;
                const barH = Math.max(4, (w.driftPct / maxPct) * (chartH - 52));
                const y = chartH - 28 - barH;
                const fill = w.clusterFlag ? "#b91c1c" : w.wardId === selectedWard ? "#0e6b64" : "#649e99";
                return (
                  <g
                    key={w.wardId}
                    style={{ cursor: "pointer" }}
                    onClick={() => setSelectedWard(w.wardId)}
                  >
                    <rect x={x} y={y} width={barW} height={barH} rx="6" fill={fill} />
                    <text
                      x={x + barW / 2}
                      y={y - 5}
                      textAnchor="middle"
                      fontSize="10.5"
                      fontWeight="700"
                      fill="#17212b"
                    >
                      {w.driftPct}%
                    </text>
                    <text
                      x={x + barW / 2}
                      y={chartH - 8}
                      textAnchor="middle"
                      fontSize="10.5"
                      fontWeight={w.wardId === selectedWard ? "700" : "400"}
                      fill="#17212b"
                    >
                      {w.label}
                    </text>
                  </g>
                );
              })}
            </svg>

            {clusterWards.length > 0 && (
              <div className="action-box stack" style={{ background: "#fef2f2", borderColor: "#fecaca" }}>
                <span className="tier-pill tier-RED">
                  <AlertTriangle size={14} aria-hidden="true" />
                  <span>संभावित क्लस्टर संकेत</span>
                </span>
                <p className="reason-text">
                  {clusterWards
                    .map((w) => `${w.label}: ${w.earlyDrift} बच्चे (${w.driftPct}%) शुरुआती गिरावट`)
                    .join(" · ")}
                </p>
                <button
                  type="button"
                  className="secondary-btn"
                  onClick={() => handleCopyBmoDraft(clusterWards[0])}
                  style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", gap: "6px" }}
                >
                  <Copy size={16} aria-hidden="true" />
                  <span>{copiedBmo ? "BMO संदेश कॉपी हुआ" : "BMO संदेश कॉपी करें"}</span>
                </button>
              </div>
            )}
          </div>

          {/* Active Ward Detail */}
          {activeWard && (
            <div className="card stack">
              <div className="row-between">
                <h3>{activeWard.label} — प्राथमिकता सूची</h3>
                {activeWard.clusterFlag ? (
                  <span className="tier-pill tier-RED">संभावित क्लस्टर संकेत: {activeWard.driftPct}%</span>
                ) : (
                  <span className="info-pill">
                    कुल {activeWard.total} · लाल {activeWard.red} · पीला {activeWard.yellow}
                  </span>
                )}
              </div>

              <div className="timeline-list">
                {activeWard.items
                  .filter((it) => it.risk.tier !== "GREEN")
                  .slice(0, 12)
                  .map(({ child, risk }) => (
                    <button
                      key={child.child_id}
                      type="button"
                      className="timeline-row"
                      style={{ width: "100%", textAlign: "left" }}
                      onClick={() => onSelectChild?.(child.child_id)}
                    >
                      <div className="row-between">
                        <strong>{child.name_hi || child.name}</strong>
                        <span className={`tier-inline tier-inline-${risk.tier}`}>
                          {risk.tier === "RED" ? "तुरंत देखें" : "ध्यान दें"}
                        </span>
                      </div>
                      <p className="muted" style={{ marginTop: "2px" }}>
                        {risk.ageMonths} माह · {risk.reasonHi}
                      </p>
                    </button>
                  ))}
              </div>
            </div>
          )}
        </>
      )}

      {supTab === "REFERRALS" && (
        <div className="card stack">
          <h3>NRC रेफरल ट्रैकर</h3>
          {referrals.length === 0 ? (
            <p className="muted">कोई NRC रेफरल दर्ज नहीं है।</p>
          ) : (
            <div className="timeline-list">
              {referrals.map((r) => {
                const childInfo = detailsMap[r.child_id]?.child;
                const cName = childInfo?.name_hi || childInfo?.name || r.child_id;
                const isAdmitted = r.status === "ADMITTED";
                const isDischarged = r.status === "DISCHARGED";
                return (
                  <div key={r.ref_id} className="timeline-row stack">
                    <div className="row-between">
                      <strong>{cName}</strong>
                      <span className={isAdmitted || isDischarged ? "tier-inline tier-inline-GREEN" : "tier-pill tier-RED"}>
                        {REF_STATUS_HI[r.status] || r.status}
                      </span>
                    </div>
                    <p className="muted">
                      {WARD_LABELS[r.ward_id] || r.ward_id} · कारण: {r.criteria}
                    </p>
                    <div className="pill-row">
                      {!isAdmitted && !isDischarged && (
                        <button
                          type="button"
                          className="primary-btn"
                          style={{ width: "auto", padding: "8px 14px" }}
                          disabled={updatingRefId === r.ref_id}
                          onClick={() => handleUpdateReferral(r, "ADMITTED")}
                        >
                          भर्ती पुष्टि करें
                        </button>
                      )}
                      {isAdmitted && (
                        <button
                          type="button"
                          className="secondary-btn"
                          style={{ width: "auto", padding: "8px 14px" }}
                          disabled={updatingRefId === r.ref_id}
                          onClick={() => handleUpdateReferral(r, "DISCHARGED")}
                        >
                          छुट्टी पूर्ण चिह्नित करें
                        </button>
                      )}
                      <button
                        type="button"
                        className="text-link-btn"
                        onClick={() => onSelectChild?.(r.child_id)}
                      >
                        विवरण देखें
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {supTab === "DQ_THR" && (
        <div className="stack">
          <div className="card stack">
            <h3>THR वितरण बनाम स्टॉकआउट विभाजन</h3>
            <div className="pill-row">
              <span className="info-pill">प्राप्त: {thrSummary.collected}</span>
              <span className="info-pill">स्टॉकआउट (प्रशासन): {thrSummary.stockout}</span>
              <span className="info-pill">परिवार अनुपस्थित: {thrSummary.familyAbsent}</span>
            </div>
            <p className="muted">
              स्टॉकआउट वाले महीनों को परिवार की अनदेखी (Drop-off) में नहीं गिना जाता।
            </p>
          </div>

          <div className="card stack">
            <div className="row-between">
              <h3>डेटा गुणवत्ता जांच</h3>
              <span className="info-pill">
                <ShieldAlert size={14} aria-hidden="true" /> {dqIssues.length} संदिग्ध माप
              </span>
            </div>
            {dqIssues.length === 0 ? (
              <p className="muted">कोई घटती लंबाई या बड़ी त्रुटि नहीं मिली।</p>
            ) : (
              <div className="timeline-list">
                {dqIssues.slice(0, 10).map((d, idx) => (
                  <button
                    key={`${d.childId}_${idx}`}
                    type="button"
                    className="timeline-row"
                    style={{ width: "100%", textAlign: "left" }}
                    onClick={() => onSelectChild?.(d.childId)}
                  >
                    <div className="row-between">
                      <strong>{d.name}</strong>
                      <span className="muted">{WARD_LABELS[d.wardId] || d.wardId}</span>
                    </div>
                    <p className="muted">
                      लंबाई घटी: {d.prevCm} सेमी → {d.currCm} सेमी
                    </p>
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="card stack">
            <h3>कार्यकर्ता प्रशिक्षण तैयारी (Abhyas)</h3>
            <div className="timeline-list">
              {wardStats.map((w) => (
                <div key={w.wardId} className="timeline-row row-between">
                  <div>
                    <strong>{w.aww?.name_hi || w.label}</strong>
                    <p className="muted">{w.label}</p>
                  </div>
                  <span className={w.awwTrained ? "tier-inline tier-inline-GREEN" : "tier-inline tier-inline-YELLOW"}>
                    {w.awwTrained ? (
                      <>
                        <CheckCircle2 size={14} aria-hidden="true" /> प्रशिक्षित
                      </>
                    ) : (
                      "प्रशिक्षण बाकी"
                    )}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
