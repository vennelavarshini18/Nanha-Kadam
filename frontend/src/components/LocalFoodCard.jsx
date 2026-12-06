import { useMemo } from "react";
import { Utensils } from "lucide-react";
import { isFeatureEnabled } from "../lib/features.js";
import { useLang } from "../lib/i18n.js";
import { getLocalFoodSuggestions } from "../lib/stretchFeatures.js";

/**
 * Shared F15 Local-Food Advice Card ("आज के लिए 3 आसान विकल्प") behind `features.foods`.
 */
export default function LocalFoodCard({ ageMonths = 12, trigger = "ROUTINE" }) {
  const { lang, tr } = useLang();
  const foodsEnabled = isFeatureEnabled("foods", false);

  const items = useMemo(
    () => (foodsEnabled ? getLocalFoodSuggestions({ ageMonths, trigger }) : []),
    [foodsEnabled, ageMonths, trigger],
  );

  if (!foodsEnabled || items.length === 0) return null;

  return (
    <div className="card stack" aria-label={tr("स्थानीय पोषण आहार सुझाव", "Local Food Advice")}>
      <div className="row-between">
        <strong style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}>
          <Utensils size={16} color="var(--brand-primary)" aria-hidden="true" />
          <span>{tr("आज के लिए 3 आसान विकल्प", "3 Easy Local Options Today")}</span>
        </strong>
        <span className="info-pill" style={{ fontSize: "11px" }}>
          {Math.round(Number(ageMonths || 0))} {tr("माह", "mo")}
        </span>
      </div>

      <div className="timeline-list">
        {items.map((food) => (
          <div key={food.food_id} className="timeline-row stack" style={{ gap: "3px" }}>
            <strong style={{ fontSize: "14px" }}>
              {lang === "en" ? food.name_en : food.name_hi}
            </strong>
            <p className="muted" style={{ fontSize: "13px", color: "var(--text-high-contrast)" }}>
              {lang === "en" ? food.tip_en : food.tip_hi}
            </p>
            {food.safety_note_hi && (
              <p className="muted" style={{ fontSize: "11.5px", color: "#92400E" }}>
                ⚠ {food.safety_note_hi}
              </p>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
