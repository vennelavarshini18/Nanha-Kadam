import { useLang } from "../lib/i18n.js";
import "./dataIntegrity.css";

export default function MeasurementIntegrityWarning({ warning }) {
  const { tr } = useLang();
  if (!warning) return null;
  return (
    <div className="integrity-advisory" role="status">
      <span className="integrity-pill integrity-pill--sand">{tr("डेटा की जाँच करें", "Review reading")}</span>
      <p>{tr(warning.message_hi, warning.message_en)}</p>
    </div>
  );
}
