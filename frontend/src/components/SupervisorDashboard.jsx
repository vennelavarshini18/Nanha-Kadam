import { useMemo, useState } from "react";
import { AlertTriangle, CheckCircle2, ShieldAlert, Users } from "lucide-react";

const WARD_LABELS = {
  ward_1: "वार्ड 1",
  ward_2: "वार्ड 2",
  ward_3: "वार्ड 3 (हीरो वार्ड)",
  ward_4: "वार्ड 4",
  ward_5: "वार्ड 5",
};

export default function SupervisorDashboard({
  evaluatedChildren,
  detailsMap,
  onSelectChild,
}) {
  const [selectedWard, setSelectedWard] = useState("ward_3");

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
      const g = groups[wid] || (groups[wid] = { wardId: wid, label: wid, total: 0, red: 0, yellow: 0, green: 0, earlyDrift: 0, items: [] });
      g.total += 1;
      g.items.push(item);
      if (item.risk.tier === "RED") g.red += 1;
      else if (item.risk.tier === "YELLOW") g.yellow += 1;
      else g.green += 1;
      if (item.risk.tier === "YELLOW" && item.risk.l1Class === "NORMAL") {
        g.earlyDrift += 1;
      }
    }

    return Object.values(groups).map((g) => {
      const driftPct = g.total > 0 ? Math.round((g.earlyDrift / g.total) * 1000) / 10 : 0;
      const clusterFlag = driftPct > 15 && g.earlyDrift >= 5;
      const thrStockout = g.wardId === "ward_3";
      const awwTrained = g.wardId !== "ward_5";
      return { ...g, driftPct, clusterFlag, thrStockout, awwTrained };
    });
  }, [evaluatedChildren]);

  const activeWard = wardStats.find((w) => w.wardId === selectedWard) || wardStats[0];
  const clusterWards = wardStats.filter((w) => w.clusterFlag);
  const totalNonScripted = wardStats.reduce((s, w) => s + w.total, 0);

  return (
    <section className="stack" style={{ paddingBottom: "48px" }} aria-labelledby="sup-title">
      <div className="card stack">
        <div className="row-between">
          <div>
            <h1 id="sup-title" className="page-title">मुख्य सेविका डैशबोर्ड</h1>
            <p className="muted">सैंपल ग्राम · 5 वार्ड · {totalNonScripted} बच्चे</p>
          </div>
          <span className="info-pill">
            <Users size={15} aria-hidden="true" /> 4/5 AWW प्रशिक्षित
          </span>
        </div>

        {clusterWards.length > 0 && (
          <div className="hero-card" style={{ borderColor: "var(--tier-red)" }}>
            <span className="tier-pill tier-RED">
              <AlertTriangle size={14} aria-hidden="true" />
              <span>क्लस्टर चेतावनी</span>
            </span>
            <p className="reason-text">
              {clusterWards.map((w) => `${w.label}: ${w.earlyDrift} बच्चे (${w.driftPct}%) शुरुआती गिरावट + THR स्टॉकआउट`).join(" · ")}
            </p>
          </div>
        )}
      </div>

      <div className="stack">
        {wardStats.map((w) => (
          <button
            key={w.wardId}
            type="button"
            className="card stack"
            onClick={() => setSelectedWard(w.wardId)}
            style={{
              textAlign: "left",
              cursor: "pointer",
              border: selectedWard === w.wardId ? "2px solid var(--brand-primary)" : undefined,
            }}
          >
            <div className="row-between">
              <strong>{w.label}</strong>
              {w.clusterFlag ? (
                <span className="tier-pill tier-RED">क्लस्टर: {w.driftPct}%</span>
              ) : !w.awwTrained ? (
                <span className="tier-pill tier-YELLOW">प्रशिक्षण अधूरा</span>
              ) : (
                <span className="tier-inline tier-inline-GREEN">
                  <CheckCircle2 size={14} aria-hidden="true" /> सामान्य
                </span>
              )}
            </div>
            <div className="pill-row">
              <span className="info-pill">कुल: {w.total}</span>
              <span className="info-pill">लाल: {w.red}</span>
              <span className="info-pill">पीला: {w.yellow}</span>
              <span className="info-pill">हरा: {w.green}</span>
              {w.thrStockout && <span className="info-pill">THR स्टॉकआउट</span>}
            </div>
          </button>
        ))}
      </div>

      {activeWard && (
        <div className="card stack">
          <div className="row-between">
            <h3>{activeWard.label} — प्राथमिकता सूची</h3>
            {!activeWard.awwTrained && (
              <span className="muted" style={{ display: "inline-flex", alignItems: "center", gap: "4px" }}>
                <ShieldAlert size={14} /> डेटा गुणवत्ता जांच आवश्यक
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
                  style={{ width: "100%", textAlign: "left", cursor: "pointer" }}
                  onClick={() => onSelectChild?.(child.child_id)}
                >
                  <div className="row-between">
                    <strong>{child.name_hi || child.name}</strong>
                    <span className={`tier-inline tier-inline-${risk.tier}`}>{risk.tier}</span>
                  </div>
                  <p className="muted" style={{ marginTop: "2px" }}>
                    {risk.ageMonths} माह · {risk.reasonHi}
                  </p>
                </button>
              ))}
          </div>
        </div>
      )}
    </section>
  );
}
