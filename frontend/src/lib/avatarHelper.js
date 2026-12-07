/**
 * Select character illustration avatar dynamically by child age (< 12 mo) and sex.
 */
export function getChildAvatarSrc(child, ageMonths = 24) {
  if (Number(ageMonths) < 12) {
    return "/illustrations/infant-0-6m.png";
  }
  if (String(child?.sex || "").toUpperCase() === "F") {
    return "/illustrations/child-girl.png";
  }
  return "/illustrations/child-boy.png";
}
