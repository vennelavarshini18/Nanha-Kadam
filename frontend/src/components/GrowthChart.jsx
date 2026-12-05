import { useMemo, useState } from "react";

const METRICS = [
  { id: "weight_kg", label: "वजन (किग्रा)", unit: "किग्रा", color: "#0e6b64" },
  { id: "len_ht_cm", label: "लंबाई (सेमी)", unit: "सेमी", color: "#1d4ed8" },
  { id: "muac_cm", label: "MUAC (सेमी)", unit: "सेमी", color: "#9a5b04" },
];

export default function GrowthChart({ measurements = [] }) {
  const [metric, setMetric] = useState("weight_kg");
  const cfg = METRICS.find((m) => m.id === metric) || METRICS[0];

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
        <h3>वृद्धि ग्राफ</h3>
        {points.length > 0 && (
          <span className="muted">
            नवीनतम: {points[points.length - 1][metric]} {cfg.unit}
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
            {m.label.split(" ")[0]}
          </button>
        ))}
      </div>

      {points.length === 0 ? (
        <p className="muted" style={{ textAlign: "center", padding: "16px 0" }}>
          इस माप का ग्राफ उपलब्ध नहीं है।
        </p>
      ) : (
        <svg
          viewBox={`0 0 ${width} ${height}`}
          width="100%"
          height="150"
          role="img"
          aria-label={`${cfg.label} वृद्धि ग्राफ`}
          style={{ display: "block", overflow: "visible" }}
        >
          <line x1={padX} y1={padY} x2={width - padX} y2={padY} stroke="#ebe6dc" strokeDasharray="4 4" />
          <line x1={padX} y1={height - padY} x2={width - padX} y2={height - padY} stroke="#ebe6dc" />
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
              <circle cx={pt.x} cy={pt.y} r="4.5" fill={cfg.color} stroke="#ffffff" strokeWidth="1.5" />
              <text
                x={pt.x}
                y={pt.y - 9}
                textAnchor="middle"
                fontSize="10"
                fontWeight="700"
                fill="#17212b"
              >
                {pt.val}
              </text>
              <text
                x={pt.x}
                y={height - 4}
                textAnchor="middle"
                fontSize="9.5"
                fill="#5c6670"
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
