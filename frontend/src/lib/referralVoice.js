const hindiName = (record) => record?.name_hi?.trim() || record?.name?.trim();

export function selectLocalHindiVoice(voices) {
  const hindi = voices.filter((voice) => voice.localService && /^hi(?:-|$)/i.test(voice.lang));
  return hindi.find((voice) => voice.lang.toLowerCase() === "hi-in") || hindi[0];
}

export function referralVoiceText({ child, ward, facility, context }) {
  const wardName = hindiName(ward);
  const childName = hindiName(child);
  const facilityName = hindiName(facility)?.replace(/\s*\((?:PHC|NRC)\)/gi, "")
    || (context.type === "NRC" ? "पोषण पुनर्वास केंद्र" : "प्राथमिक स्वास्थ्य केंद्र");

  return [
    `नमस्ते। यह संदेश ${wardName ? `${wardName} के ` : ""}आंगनवाड़ी केंद्र से है।`,
    childName ? `यह संदेश ${childName} के लिए है।` : "यह संदेश आपके बच्चे के लिए है।",
    context.parent_reason_hi,
    context.parent_step_hi,
    `सुझाया गया केंद्र है, ${facilityName}।`,
  ].join(" ");
}
