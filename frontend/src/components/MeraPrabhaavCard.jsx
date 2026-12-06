import { useMemo } from "react";
import { Award, TrendingUp } from "lucide-react";
import { useLang } from "../lib/i18n.js";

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
    <article className="card stack" style={{ background: "var(--brand-tint)" }}>
      <div className="row-between">
        <strong style={{ display: "inline-flex", alignItems: "center", gap: "6px", color: "var(--brand-primary)" }}>
          <Award size={18} aria-hidden="true" />
          <span>{tr("मेरा प्रभाव", "My Impact (Mera Prabhaav)")}</span>
        </strong>
        <span className="info-pill">
          <TrendingUp size={14} aria-hidden="true" />
          <span>{stats.improved} {tr("बच्चे सुधरे", "children improved")}</span>
        </span>
      </div>
      <p className="muted" style={{ color: "var(--text-high-contrast)" }}>
        {tr(
          `आपके नियमित प्रयास से ${stats.improved} बच्चे पीले/लाल स्तर से सुरक्षित दायरे में आए हैं और ${stats.closedActions} फॉलो-अप पूरे हुए हैं।`,
          `Through your regular follow-ups, ${stats.improved} child(ren) moved from Yellow/Red to Green and ${stats.closedActions} action(s) were closed.`,
        )}
      </p>
    </article>
  );
}
