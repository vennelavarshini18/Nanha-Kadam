import { useMemo, useState } from "react";
import { useLang } from "../lib/i18n.js";

const METRICS = [
  { id: "weight_kg", label_hi: "वजन (किग्रा)", label_en: "Weight (kg)", unit_hi: "किग्रा", unit_en: "kg", color: "#3E5649" },
  { id: "len_ht_cm", label_hi: "लंबाई (सेमी)", label_en: "Length (cm)", unit_hi: "सेमी", unit_en: "cm", color: "#1E2925" },
  { id: "muac_cm", label_hi: "MUAC (सेमी)", label_en: "MUAC (cm)", unit_hi: "सेमी", unit_en: "cm", color: "#B88655" },
];

export default function GrowthChart({ measurements = [] }) {
  const { lang, tr } = useLang();
  const [metric, setMetric] = useState("weight_kg");
  const rawCfg = METRICS.find((m) => m.id === metric) || METRICS[0];
  const cfg = {
    ...rawCfg,
    label: lang === "en" ? rawCfg.label_en : rawCfg.label_hi,
    unit: lang === "en" ? rawCfg.unit_en : rawCfg.unit_hi,
  };

  const points = useMemo(() => {
    return [...measurements]
      .filter((m) => typeof m[metric] === "number" && Number.isFinite(m[metric]))
      .sort((a, b) =>
        String(a.date || a.measured_at || "").localeCompare(String(b.date || b.measured_at || "")),
      )
      .slice(-8);
  }, [measurements, metric]);

  const width = 340;
  const height = 150;
  const padX = 28;
  const padY = 20;

  const coords = useMemo(() => {
    if (points.length === 0) return { list: [], min: 0, max: 0 };
    const vals = points.map((p) => p[metric]);
    const rawMin = Math.min(...vals);
    const rawMax = Math.max(...vals);
    const span = rawMax - rawMin || 1;
    const min = Number((rawMin - span * 0.15).toFixed(1));
    const max = Number((rawMax + span * 0.15).toFixed(1));
    const ySpan = max - min || 1;

    const list = points.map((p, idx) => {
      const x =
        points.length === 1
          ? width / 2
          : padX + (idx / (points.length - 1)) * (width - padX * 2);
      const y = height - padY - ((p[metric] - min) / ySpan) * (height - padY * 2);
      return {
        x: Number(x.toFixed(1)),
        y: Number(y.toFixed(1)),
        val: p[metric],
        date: String(p.date || p.measured_at || "").slice(5, 10),
      };
    });
    return { list, min: rawMin, max: rawMax };
  }, [points, metric]);

  const polylinePoints = coords.list.map((c) => `${c.x},${c.y}`).join(" ");

  return (
    <div className="card stack">
      <div className="row-between">
        <h3>{tr("वृद्धि ग्राफ", "Growth Chart")}</h3>
        {points.length > 0 && (
          <span className="muted">
            {tr("नवीनतम:", "Latest:")} {points[points.length - 1][metric]} {cfg.unit}
          </span>
        )}
      </div>

      <div className="segmented-bar" style={{ gridTemplateColumns: "repeat(3, 1fr)" }}>
        {METRICS.map((m) => (
          <button
            key={m.id}
            type="button"
            className={`seg-btn ${metric === m.id ? "active" : ""}`}
            onClick={() => setMetric(m.id)}
          >
            {(lang === "en" ? m.label_en : m.label_hi).split(" ")[0]}
          </button>
        ))}
      </div>

      {points.length === 0 ? (
        <p className="muted" style={{ textAlign: "center", padding: "16px 0" }}>
          {tr("इस माप का ग्राफ उपलब्ध नहीं है।", "No chart data available for this metric.")}
        </p>
      ) : (
        <svg
          viewBox={`0 0 ${width} ${height}`}
          width="100%"
          height="150"
          role="img"
          aria-label={tr(`${cfg.label} वृद्धि ग्राफ`, `${cfg.label} growth chart`)}
          style={{ display: "block", overflow: "visible" }}
        >
          <line x1={padX} y1={padY} x2={width - padX} y2={padY} stroke="#E5DFD6" strokeDasharray="4 4" />
          <line x1={padX} y1={height - padY} x2={width - padX} y2={height - padY} stroke="#E5DFD6" />
          {coords.list.length > 1 && (
            <polyline
              fill="none"
              stroke={cfg.color}
              strokeWidth="3"
              strokeLinecap="round"
              strokeLinejoin="round"
              points={polylinePoints}
            />
          )}
          {coords.list.map((pt, i) => (
            <g key={i}>
              <circle cx={pt.x} cy={pt.y} r="4.5" fill={cfg.color} stroke="#FAF8F5" strokeWidth="1.5" />
              <text
                x={pt.x}
                y={pt.y - 9}
                textAnchor="middle"
                fontSize="10"
                fontWeight="700"
                fill="#1E2925"
              >
                {pt.val}
              </text>
              <text
                x={pt.x}
                y={height - 4}
                textAnchor="middle"
                fontSize="9.5"
                fill="#6B726E"
              >
                {pt.date}
              </text>
            </g>
          ))}
        </svg>
      )}
    </div>
  );
}
