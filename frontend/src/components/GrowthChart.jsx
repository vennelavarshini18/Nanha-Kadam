import { useEffect, useMemo, useState } from "react";
import { isFeatureEnabled } from "../lib/features.js";
import { buildZScoreForecastSeries } from "../lib/forecastChart.js";
import { useLang } from "../lib/i18n.js";

const RAW_METRICS = [
  { id: "weight_kg", label_hi: "वजन (किग्रा)", label_en: "Weight (kg)", unit_hi: "किग्रा", unit_en: "kg", color: "#3E5649" },
  { id: "len_ht_cm", label_hi: "लंबाई (सेमी)", label_en: "Length (cm)", unit_hi: "सेमी", unit_en: "cm", color: "#1E2925" },
  { id: "muac_cm", label_hi: "MUAC (सेमी)", label_en: "MUAC (cm)", unit_hi: "सेमी", unit_en: "cm", color: "#B88655" },
];

export default function GrowthChart({
  measurements = [],
  forecast = null,
  kalman = null,
  asof = "2026-10-15",
}) {
  const { lang, tr } = useLang();
  const forecastEnabled = isFeatureEnabled("forecast", true);
  const zCount = useMemo(
    () => (measurements || []).filter((m) => !m.deleted_at && typeof m.z_wfh === "number").length,
    [measurements],
  );
  const showZTab = forecastEnabled && zCount > 0;

  const [metric, setMetric] = useState(() =>
    showZTab && (forecast || zCount >= 2) ? "z_wfh" : "weight_kg",
  );

  useEffect(() => {
    if (!showZTab && metric === "z_wfh") {
      setMetric("weight_kg");
    }
  }, [showZTab, metric]);

  useEffect(() => {
    if (showZTab && (forecast || zCount >= 2)) {
      setMetric("z_wfh");
    }
  }, [measurements]);

  const zSeries = useMemo(
    () =>
      metric === "z_wfh"
        ? buildZScoreForecastSeries({ measurements, kalman, forecast, asof })
        : null,
    [metric, measurements, kalman, forecast, asof],
  );

  const rawCfg = RAW_METRICS.find((m) => m.id === metric) || RAW_METRICS[0];
  const cfg = {
    ...rawCfg,
    label: lang === "en" ? rawCfg.label_en : rawCfg.label_hi,
    unit: lang === "en" ? rawCfg.unit_en : rawCfg.unit_hi,
  };

  const points = useMemo(() => {
    if (metric === "z_wfh") return [];
    return [...measurements]
      .filter((m) => typeof m[metric] === "number" && Number.isFinite(m[metric]))
      .sort((a, b) =>
        String(a.date || a.measured_at || "").localeCompare(String(b.date || b.measured_at || "")),
      )
      .slice(-8);
  }, [measurements, metric]);

  const width = 340;
  const height = 160;
  const padX = 32;
  const padY = 20;

  const coords = useMemo(() => {
    if (metric === "z_wfh" || points.length === 0) return { list: [], min: 0, max: 0 };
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

  const metricTabs = RAW_METRICS.map((m) => ({
    id: m.id,
    label: (lang === "en" ? m.label_en : m.label_hi).split(" ")[0],
  }));
  const tabButtons = showZTab
    ? [{ id: "z_wfh", label: tr("WHZ अनुमान", "WHZ Forecast") }, ...metricTabs]
    : metricTabs;

  function renderZScoreSvg() {
    if (!zSeries || zSeries.observed.length === 0) {
      return (
        <p className="muted" style={{ textAlign: "center", padding: "16px 0" }}>
          {tr("WHZ मान उपलब्ध नहीं हैं।", "No WHZ z-score history available.")}
        </p>
      );
    }

    const { observed, filtered, projection, yMin, yMax, hasProjection } = zSeries;
    const histCount = observed.length;
    const histEndX = hasProjection ? width * 0.62 : width - padX;
    const projEndX = width - padX;
    const yToSvg = (zVal) =>
      Number((height - padY - ((zVal - yMin) / (yMax - yMin || 1)) * (height - padY * 2)).toFixed(1));

    const obsCoords = observed.map((p, idx) => {
      const x =
        histCount === 1
          ? (padX + histEndX) / 2
          : padX + (idx / (histCount - 1)) * (histEndX - padX);
      return { x: Number(x.toFixed(1)), y: yToSvg(p.z), z: p.z, date: p.date.slice(5, 10) };
    });

    const filtCoords = filtered.map((p, idx) => ({
      x: obsCoords[idx]?.x ?? padX,
      y: yToSvg(p.z),
      z: p.z,
    }));

    const projCoords = projection.map((p, idx) => {
      const ratio = projection.length <= 1 ? 0 : idx / (projection.length - 1);
      const anchorX = obsCoords[obsCoords.length - 1]?.x ?? histEndX;
      const x = Number((anchorX + ratio * (projEndX - anchorX)).toFixed(1));
      return {
        x,
        yCenter: yToSvg(p.zCenter),
        yLow: yToSvg(p.zLow),
        yHigh: yToSvg(p.zHigh),
        wk: p.weekOffset,
      };
    });

    const bandPoly =
      projCoords.length >= 2
        ? [
            ...projCoords.map((p) => `${p.x},${p.yHigh}`),
            ...[...projCoords].reverse().map((p) => `${p.x},${p.yLow}`),
          ].join(" ")
        : "";

    const yZero = yToSvg(0);
    const yMam = yToSvg(-2.0);
    const ySam = yToSvg(-3.0);

    return (
      <div className="stack" style={{ gap: "6px" }}>
        <svg
          viewBox={`0 0 ${width} ${height}`}
          width="100%"
          height="160"
          role="img"
          aria-label={tr("WHZ Z-स्कोर वृद्धि और पूर्वानुमान ग्राफ", "WHZ z-score & forecast chart")}
          style={{ display: "block", overflow: "visible" }}
        >
          {/* Reference & WHO Threshold Lines */}
          <line x1={padX} y1={yZero} x2={width - padX} y2={yZero} stroke="#E2E8F0" strokeDasharray="3 3" />
          <text x={4} y={yZero + 3} fontSize="8.5" fill="#64748B">0 SD</text>

          <line x1={padX} y1={yMam} x2={width - padX} y2={yMam} stroke="#D97706" strokeWidth="1.3" strokeDasharray="5 4" />
          <text x={4} y={yMam + 3} fontSize="8.5" fontWeight="700" fill="#B45309">-2 SD</text>

          <line x1={padX} y1={ySam} x2={width - padX} y2={ySam} stroke="#DC2626" strokeWidth="1.3" strokeDasharray="5 4" />
          <text x={4} y={ySam + 3} fontSize="8.5" fontWeight="700" fill="#B91C1C">-3 SD</text>

          {/* 80% Dashed Projection Band */}
          {bandPoly && (
            <polygon
              points={bandPoly}
              fill="rgba(217, 119, 6, 0.16)"
              stroke="#D97706"
              strokeWidth="1"
              strokeDasharray="3 3"
            />
          )}

          {/* Central Projection Trajectory */}
          {projCoords.length >= 2 && (
            <polyline
              fill="none"
              stroke="#B45309"
              strokeWidth="2.2"
              strokeDasharray="5 4"
              points={projCoords.map((p) => `${p.x},${p.yCenter}`).join(" ")}
            />
          )}

          {/* Observed WHZ History */}
          {obsCoords.length > 1 && (
            <polyline
              fill="none"
              stroke="#64748B"
              strokeWidth="2"
              points={obsCoords.map((c) => `${c.x},${c.y}`).join(" ")}
            />
          )}

          {/* Kalman Filtered Path */}
          {filtCoords.length > 1 && (
            <polyline
              fill="none"
              stroke="#0F766E"
              strokeWidth="2.8"
              strokeLinecap="round"
              strokeLinejoin="round"
              points={filtCoords.map((c) => `${c.x},${c.y}`).join(" ")}
            />
          )}

          {obsCoords.map((pt, i) => (
            <g key={i}>
              <circle cx={pt.x} cy={pt.y} r="4" fill="#3E5649" stroke="#FAF8F5" strokeWidth="1.5" />
              <text x={pt.x} y={pt.y - 8} textAnchor="middle" fontSize="9.5" fontWeight="700" fill="#1E2925">
                {pt.z}
              </text>
              <text x={pt.x} y={height - 4} textAnchor="middle" fontSize="9" fill="#6B726E">
                {pt.date}
              </text>
            </g>
          ))}

          {hasProjection && projCoords.length >= 2 && (
            <text
              x={projCoords[projCoords.length - 1].x}
              y={height - 4}
              textAnchor="end"
              fontSize="9"
              fontWeight="600"
              fill="#B45309"
            >
              +{projCoords[projCoords.length - 1].wk}w
            </text>
          )}
        </svg>

        <div className="row-between" style={{ fontSize: "11.5px", color: "var(--text-muted)" }}>
          <span>{tr("अनुमान, गारंटी नहीं", "Estimate, not a guarantee")}</span>
          {forecast ? (
            <strong style={{ color: "#B45309" }}>
              ~{forecast.weeksLow}–{forecast.weeksHigh} {tr(`सप्ताह में ${forecast.target}`, `wk to ${forecast.target}`)}
            </strong>
          ) : (
            <span>{tr("WHO: -2 MAM · -3 SAM", "WHO: -2 MAM · -3 SAM")}</span>
          )}
        </div>
        <div className="pill-row" style={{ gap: "10px", fontSize: "11px", color: "var(--text-muted)", flexWrap: "wrap" }}>
          <span style={{ display: "inline-flex", alignItems: "center", gap: "4px" }}>
            <span style={{ width: "10px", height: "3px", background: "#64748B", display: "inline-block" }} />
            {tr("मापा गया WHZ", "Observed WHZ")}
          </span>
          {filtered.length > 1 && (
            <span style={{ display: "inline-flex", alignItems: "center", gap: "4px" }}>
              <span style={{ width: "10px", height: "3px", background: "#0F766E", display: "inline-block" }} />
              {tr("फ़िल्टर्ड रुझान", "Kalman Filtered")}
            </span>
          )}
          {hasProjection && (
            <span style={{ display: "inline-flex", alignItems: "center", gap: "4px" }}>
              <span style={{ width: "10px", height: "8px", background: "rgba(217, 119, 6, 0.25)", border: "1px dashed #D97706", display: "inline-block" }} />
              {tr("80% अनुमानित दायरा", "80% Projection Band")}
            </span>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="card stack">
      <div className="row-between">
        <h3>{tr("वृद्धि ग्राफ", "Growth Chart")}</h3>
        {metric === "z_wfh" && zSeries?.observed?.length > 0 ? (
          <span className="muted">
            WHZ {zSeries.observed[zSeries.observed.length - 1].z}
            {kalman ? ` (${tr("फ़िल्टर्ड", "Filtered")} ${Number(kalman.z_filtered).toFixed(2)})` : ""}
          </span>
        ) : (
          points.length > 0 && (
            <span className="muted">
              {tr("नवीनतम:", "Latest:")} {points[points.length - 1][metric]} {cfg.unit}
            </span>
          )
        )}
      </div>

      <div
        className="segmented-bar"
        style={{ gridTemplateColumns: `repeat(${tabButtons.length}, 1fr)` }}
      >
        {tabButtons.map((m) => (
          <button
            key={m.id}
            type="button"
            className={`seg-btn ${metric === m.id ? "active" : ""}`}
            onClick={() => setMetric(m.id)}
          >
            {m.label}
          </button>
        ))}
      </div>

      {metric === "z_wfh" ? (
        renderZScoreSvg()
      ) : points.length === 0 ? (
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
