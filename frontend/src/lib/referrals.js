import contexts from "../../../content/referral_contexts.json" with { type: "json" };

export function canPrepareChildReferral(child) {
  return Boolean(child && !child.is_practice && !child.deleted_at && child.status !== "MIGRATED_OUT");
}

export function referralContext(risk) {
  let criteria = "ROUTINE_REVIEW";
  if (risk?.l1Class === "SAM") criteria = "NRC_ASSESSMENT";
  else if (risk?.tier === "RED" || risk?.trigger === "DANGER_SIGN") criteria = "URGENT_ASSESSMENT";
  else if (risk?.trigger === "MISSED_VACCINE") criteria = "IMMUNISATION_REVIEW";
  else if (risk?.tier === "YELLOW") criteria = "GROWTH_REVIEW";
  return { criteria, ...contexts[criteria] };
}

export function selectReferralFacility(facilities, wardId, type) {
  return facilities.find((row) => row.type === type && row.ward_id === wardId)
    || facilities.find((row) => row.type === type && !row.ward_id)
    || null;
}

export function isNrcReferral(record, facilities = []) {
  if (contexts[record.criteria]) return contexts[record.criteria].type === "NRC";
  const facility = facilities.find((row) => row.facility_id === record.facility_id);
  return facility ? facility.type === "NRC" : !record.facility_id || record.facility_id.startsWith("fac_nrc");
}

export function activeReferralForContext(referrals, context, facilities) {
  return referrals.filter((ref) => !ref.deleted_at
    && ["GENERATED", "SENT", "ADMITTED"].includes(ref.status)
    && (ref.criteria === context.criteria || (context.type === "NRC" && isNrcReferral(ref, facilities))))
    .sort((a, b) => String(b.created || "").localeCompare(String(a.created || "")))[0] || null;
}

export function referralReasonLabel(criteria, lang) {
  return contexts[criteria]?.[`reason_${lang}`] || criteria;
}
