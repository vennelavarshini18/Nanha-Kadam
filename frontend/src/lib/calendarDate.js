const indiaCalendar = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Kolkata",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

export function indiaDate(date = new Date()) {
  const parts = Object.fromEntries(indiaCalendar.formatToParts(date).map(({ type, value }) => [type, value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

export function millisecondsUntilIndiaMidnight(now = new Date()) {
  const startOfDay = Date.parse(`${indiaDate(now)}T00:00:00+05:30`);
  return startOfDay + 86_400_000 - now.getTime();
}
