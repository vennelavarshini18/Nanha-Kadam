function hash(value) {
  let result = 2166136261;
  for (const byte of new TextEncoder().encode(value)) {
    result = Math.imul(result ^ byte, 16777619) >>> 0;
  }
  return result;
}

export function familyCode(householdId) {
  return String(hash(`ration:${householdId}`) % 10000).padStart(4, "0");
}

export function thrId(...parts) {
  const key = parts.join(":");
  const digits = Array.from({ length: 4 }, (_, index) => hash(`${index}:${key}`).toString(16).padStart(8, "0")).join("");
  return `${digits.slice(0, 8)}-${digits.slice(8, 12)}-8${digits.slice(13, 16)}-8${digits.slice(17, 20)}-${digits.slice(20)}`;
}
