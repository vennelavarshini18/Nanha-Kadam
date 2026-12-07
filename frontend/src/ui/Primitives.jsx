import { Volume2 } from "lucide-react";

export const SEMANTIC_TINTS = {
  GREEN: {
    bg: "#E6ECE8",
    border: "#C5D3CA",
    text: "#2F483B",
    badge: "#3D6B52",
  },
  YELLOW: {
    bg: "#EFE3D6",
    border: "#DFCBB5",
    text: "#6E4726",
    badge: "#B88655",
  },
  RED: {
    bg: "#F9EAEA",
    border: "#ECC8C8",
    text: "#8E2425",
    badge: "#C83E3B",
  },
};

export function SurfaceCard({
  children,
  className = "",
  accentTier = null,
  style = {},
  ...rest
}) {
  const accentColor = accentTier ? SEMANTIC_TINTS[accentTier]?.badge : null;
  return (
    <div
      className={`nk-surface-card ${className}`.trim()}
      style={{
        ...(accentColor ? { borderLeft: `4px solid ${accentColor}` } : {}),
        ...style,
      }}
      {...rest}
    >
      {children}
    </div>
  );
}

export function TierBadge({ tier = "GREEN", label, Icon = null, solid = false }) {
  const norm = String(tier || "GREEN").trim().toUpperCase();
  const palette = SEMANTIC_TINTS[norm] || SEMANTIC_TINTS.GREEN;
  return (
    <span
      className="nk-tier-badge"
      data-tier={norm}
      style={
        solid
          ? {
              background: palette.badge,
              borderColor: palette.badge,
              color: "#FFFFFF",
            }
          : {
              background: palette.bg,
              borderColor: palette.border,
              color: palette.text,
            }
      }
    >
      {Icon && <Icon size={14} aria-hidden="true" />}
      <span>{label}</span>
    </span>
  );
}

export function PrimaryButton({ children, className = "", ...rest }) {
  return (
    <button type="button" className={`primary-btn ${className}`.trim()} {...rest}>
      {children}
    </button>
  );
}

export function SecondaryButton({ children, className = "", ...rest }) {
  return (
    <button type="button" className={`secondary-btn ${className}`.trim()} {...rest}>
      {children}
    </button>
  );
}

export function StatTile({ label, value, sub, tone = null, children }) {
  const tint = tone ? SEMANTIC_TINTS[tone] : null;
  return (
    <div
      className="nk-stat-tile"
      style={
        tint
          ? {
              background: tint.bg,
              borderColor: tint.border,
            }
          : undefined
      }
    >
      <p className="eyebrow" style={tint ? { color: tint.text } : undefined}>
        {label}
      </p>
      <strong
        style={{
          fontSize: "26px",
          lineHeight: 1.15,
          color: tint ? tint.text : "#1E2925",
        }}
      >
        {value}
      </strong>
      {sub && (
        <span className="muted" style={tint ? { color: tint.text } : undefined}>
          {sub}
        </span>
      )}
      {children}
    </div>
  );
}

export function AudioPlayButton({
  speaking = false,
  label = "सुनें",
  speakingLabel = "बोल रहा है...",
  onClick,
}) {
  return (
    <button
      type="button"
      className="secondary-btn"
      onClick={onClick}
      style={{
        width: "auto",
        minHeight: "40px",
        padding: "6px 12px",
        display: "inline-flex",
        alignItems: "center",
        gap: "6px",
        fontSize: "14px",
      }}
    >
      <Volume2 size={15} aria-hidden="true" />
      <span>{speaking ? speakingLabel : label}</span>
    </button>
  );
}
