import semver from "semver";

/**
 * Checks whether an installed native app version satisfies a release's target range.
 * `targetRange` is a standard semver range ("*", ">=1.2.0 <2.0.0", "^1.4.0", etc.) — the
 * same syntax used in package.json dependency ranges.
 */
export function matchesRange(appVersion: string, targetRange: string): boolean {
  const cleaned = semver.valid(semver.coerce(appVersion));
  if (!cleaned) return false;
  if (targetRange.trim() === "*" || targetRange.trim() === "") return true;
  return semver.satisfies(cleaned, targetRange, { includePrerelease: true });
}

export function isValidRange(range: string): boolean {
  return semver.validRange(range) !== null;
}
