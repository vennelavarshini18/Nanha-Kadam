import { useLang } from "../lib/i18n.js";

export function FootprintLogo({
  size = 28,
  color = "#513366",
  blobColor = "#D8CAE8",
  alt = "Nanha Kadam",
  className = "",
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 100 100"
      fill="none"
      role="img"
      aria-label={alt}
      className={className}
      style={{ flexShrink: 0, display: "block" }}
    >
      {/* Soft lavender organic blob */}
      <path
        d="M34 6C44 4 49 14 54 22C60 31 73 27 83 34C94 42 97 59 91 74C85 88 68 95 54 90C41 85 38 78 25 78C12 78 5 64 7 44C9 24 20 8 34 6Z"
        fill={blobColor}
      />
      {/* Left footprint */}
      <path
        d="M27 48C33 41 44 42 48 50C51 56 46 62 48 68C50 74 56 79 52 85C47 91 37 89 31 80C24 70 21 55 27 48Z"
        fill={color}
      />
      <ellipse cx="22" cy="44" rx="2.6" ry="3.1" transform="rotate(-24 22 44)" fill={color} />
      <ellipse cx="26" cy="38.5" rx="2.7" ry="3.4" transform="rotate(-18 26 38.5)" fill={color} />
      <ellipse cx="31.5" cy="34.5" rx="2.9" ry="3.7" transform="rotate(-12 31.5 34.5)" fill={color} />
      <ellipse cx="37.5" cy="32" rx="3.1" ry="4.0" transform="rotate(-6 37.5 32)" fill={color} />
      <ellipse cx="44.5" cy="32" rx="3.9" ry="5.1" transform="rotate(2 44.5 32)" fill={color} />

      {/* Right footprint */}
      <path
        d="M58 29C63 23 74 24 79 34C84 44 82 60 74 68C67 75 58 72 58 64C58 58 63 52 63 46C63 40 53 35 58 29Z"
        fill={color}
      />
      <ellipse cx="56" cy="18" rx="4.0" ry="5.2" transform="rotate(-6 56 18)" fill={color} />
      <ellipse cx="64" cy="15.5" rx="3.1" ry="4.0" transform="rotate(4 64 15.5)" fill={color} />
      <ellipse cx="70.5" cy="16.5" rx="2.9" ry="3.7" transform="rotate(10 70.5 16.5)" fill={color} />
      <ellipse cx="76.5" cy="19.5" rx="2.7" ry="3.4" transform="rotate(16 76.5 19.5)" fill={color} />
      <ellipse cx="81" cy="24" rx="2.5" ry="3.0" transform="rotate(24 81 24)" fill={color} />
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
