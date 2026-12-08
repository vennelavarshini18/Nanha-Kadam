import { useLang } from "../lib/i18n.js";
import { auditRate } from "../lib/wardAudit.js";

export const auditLabels = {
  urgent: ["गंभीर कुपोषण", "Urgent · SAM"],
  watch: ["मध्यम कुपोषण और गिरावट", "Watch · MAM & drift"],
  recovery: ["गंभीर कुपोषण के बाद निगरानी", "Post-SAM recovery hold"],
  postSam: ["गंभीर कुपोषण के बाद सुधार", "Post-SAM recovery"],
  health: ["बीमारी और बकाया टीके", "Illness & Overdue UIP"],
  coverage: ["वजन कवरेज", "Weighing Coverage"],
  field: ["कार्य एवं लोकेशन जाँच", "Field & GPS Audit"],
  gps: ["गृह भेंट लोकेशन सत्यापन", "GPS Verification Rate"],
  quality: ["माप की गुणवत्ता और तराज़ू जाँच", "Data quality & scale check"],
  closure: ["समय पर पूरे फॉलो-अप", "Follow-up closure"],
  stockout: ["राशन की कमी", "Ration stockouts"],
  burden: ["गंभीर कुपोषण और गिरावट", "SAM & Drift Burden"],
};
const subLabels = {
  nrc: ["पोषण केंद्र रेफरल खुले", "NRC referrals open"],
  urgentOther: ["अन्य तत्काल मामले", "other urgent cases"],
  stockout: ["आपूर्ति में कमी", "stockout records"],
  rationMiss: ["राशन नहीं लिया", "missed pickups"],
  monitor: ["निगरानी में", "on recovery watch"],
  vaccines: ["बकाया टीके", "overdue vaccines"],
  illness: ["बुखार या दस्त", "fever or diarrhoea"],
  missing: ["वजन नहीं हुआ", "not weighed"],
  out: ["घर की सीमा से बाहर", "out-of-range visits"],
  dq: ["गुणवत्ता संकेत", "quality alerts"],
  pins: ["पिन बदले", "pin updates"],
  scale: ["तराज़ू जाँच", "scale checks"],
  overdue: ["फॉलो-अप बकाया", "overdue follow-ups"],
};
export const auditPercent = new Intl.NumberFormat("en-IN", { style: "percent", maximumFractionDigits: 1 });

export function auditFigure(cell) {
  if (cell.denominator == null) return String(cell.n);
  return cell.denominator ? `${cell.n} / ${cell.denominator} · ${auditPercent.format(auditRate(cell))}` : cell.n ? String(cell.n) : "—";
}

export function AuditSubstates({ cell }) {
  const { tr } = useLang();
  const entries = auditBreakdown(cell, tr);
  if (!entries.length) return null;
  return <div className="ward-audit-substates">
    {entries.map((text) => <span key={text}>{text}</span>)}
  </div>;
}

export function auditBreakdown(cell, tr) {
  return cell.subs.filter(({ count }) => count > 0).map(({ key, count }) => `${count} ${tr(...subLabels[key])}`);
}

export function fieldBreakdown(cells, tr) {
  return [
    `${tr("लोकेशन सत्यापित", "GPS verified")}: ${auditFigure(cells.gps)}`,
    `${tr("मान्य माप", "Measurements passed quality checks")}: ${auditFigure({
      n: cells.field.n - cells.gps.n, denominator: cells.field.denominator - cells.gps.denominator,
    })}`,
    `${tr("समय पर फॉलो-अप", "Follow-ups on time")}: ${auditFigure(cells.closure)}`,
  ];
}

const alertCopy = {
  nrc: ["NRC", "NRC"], stockout: ["राशन की कमी", "Stockout"], out: ["GPS संकेत", "GPS Flag"],
  dq: ["गुणवत्ता संकेत", "DQ Flag"], overdue: ["बकाया", "Overdue"], vaccines: ["बकाया टीके", "UIP due"],
  illness: ["बीमारी", "Illness"], missing: ["वजन बाकी", "Not weighed"],
};

export function auditAlert(cell, tr) {
  const alert = cell.subs.find(({ key, count }) => count > 0 && alertCopy[key]);
  return alert && `${alert.count} ${tr(...alertCopy[alert.key])}`;
}
