import { useLang } from "../lib/i18n.js";

export function FootprintLogo({ size = 28, color = "#1E2925" }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
    >
      <ellipse cx="11" cy="18" rx="4.2" ry="6.5" transform="rotate(-10 11 18)" fill={color} />
      <circle cx="8" cy="9.5" r="1.5" fill={color} />
      <circle cx="11.5" cy="8.5" r="1.4" fill={color} />
      <circle cx="14.5" cy="9.8" r="1.2" fill={color} />
      <ellipse cx="21" cy="14" rx="4.2" ry="6.5" transform="rotate(10 21 14)" fill={color} opacity="0.82" />
      <circle cx="18" cy="5.5" r="1.2" fill={color} opacity="0.82" />
      <circle cx="21" cy="4.4" r="1.4" fill={color} opacity="0.82" />
      <circle cx="24.2" cy="5.5" r="1.5" fill={color} opacity="0.82" />
    </svg>
  );
}

export function AbhyasEmpty() {
  const { t } = useLang();
  return (
    <section
      className="card stack"
      style={{
        minHeight: "60vh",
        alignItems: "center",
        justifyContent: "center",
        textAlign: "center",
        padding: "40px 24px",
      }}
    >
      <FootprintLogo size={56} />
      <p className="reason-text" style={{ fontWeight: 600 }}>
        {t("abhyasEmpty")}
      </p>
    </section>
  );
}
