import { useMemo } from "react";
import { Award, TrendingUp } from "lucide-react";
import { useLang } from "../lib/i18n.js";
import { StatTile, TierBadge } from "../ui/Primitives.jsx";

export default function MeraPrabhaavCard({ evaluatedChildren = [], detailsMap = {} }) {
  const { tr } = useLang();
  const stats = useMemo(() => {
    let improved = 0;
    let closedActions = 0;

    for (const { child, risk } of evaluatedChildren) {
      const meas = [...(detailsMap[child.child_id]?.measurements || [])].sort((a, b) =>
        String(a.date || a.measured_at || "").localeCompare(String(b.date || b.measured_at || "")),
      );
      const hadPriorRisk = meas.slice(0, -1).some((m) => m.tier === "YELLOW" || m.tier === "RED");
      if (hadPriorRisk && risk.tier === "GREEN") {
        improved += 1;
      }
      for (const act of detailsMap[child.child_id]?.actions || []) {
        if (act.status === "DONE" || act.status === "RE_MEASURED") {
          closedActions += 1;
        }
      }
    }
    return { improved, closedActions };
  }, [evaluatedChildren, detailsMap]);

  return (
    <article
      className="card stack"
      style={{
        background: "#E6ECE8",
        borderColor: "#C5D3CA",
      }}
    >
      <div className="row-between">
        <strong style={{ display: "inline-flex", alignItems: "center", gap: "6px", color: "#2F483B" }}>
          <Award size={18} aria-hidden="true" />
          <span>{tr("मेरा प्रभाव", "My Impact (Mera Prabhaav)")}</span>
        </strong>
        <TierBadge
          tier="GREEN"
          Icon={TrendingUp}
          label={`${stats.improved} ${tr("बच्चे सुधरे", "children improved")}`}
        />
      </div>
      <div className="tile-grid">
        <StatTile
          label={tr("सुधार", "Improved")}
          value={stats.improved}
          sub={tr("पीले/लाल से हरे में", "Moved to Safe tier")}
        />
        <StatTile
          label={tr("पूर्ण फॉलो-अप", "Closed Actions")}
          value={stats.closedActions}
          sub={tr("सत्यापित गृह भेंट", "Verified follow-ups")}
        />
      </div>
      <p className="muted" style={{ color: "#2F483B" }}>
        {tr(
          `आपके नियमित प्रयास से ${stats.improved} बच्चे पीले/लाल स्तर से सुरक्षित दायरे में आए हैं और ${stats.closedActions} फॉलो-अप पूरे हुए हैं।`,
          `Through your regular follow-ups, ${stats.improved} child(ren) moved from Yellow/Red to Green and ${stats.closedActions} action(s) were closed.`,
        )}
      </p>
    </article>
  );
}
