import { createHash } from "node:crypto";

/**
 * Deterministically decides whether a given device is included in a release's rollout.
 *
 * Bucketing is derived from sha256(deviceId + releaseId) rather than Math.random() so that:
 *  - the same device always gets the same answer for the same release (no flapping between
 *    "check-for-update" calls), and
 *  - as an operator ramps rollout_percentage from 10% -> 50% -> 100%, every device already
 *    included at 10% stays included — the rollout only ever grows, never reshuffles.
 */
export function assignRollout(deviceId: string, releaseId: string, percentage: number): boolean {
  if (percentage <= 0) return false;
  if (percentage >= 100) return true;

  const hash = createHash("sha256").update(`${deviceId}:${releaseId}`).digest();
  // Use the first 4 bytes as an unsigned 32-bit integer for a uniform 0-99 bucket.
  const bucket = hash.readUInt32BE(0) % 100;
  return bucket < percentage;
}

/**
 * Canary/QA targeting, layered on top of `assignRollout` rather than replacing it: an explicitly
 * allowlisted device always sees the release, *including* at `rolloutPercentage: 0` — that's the
 * point of an allowlist (ship to QA's specific devices first, hidden from the percentage rollout
 * entirely, before opening it up to anyone else at all) rather than just an early slice of the same
 * percentage bucket. A non-allowlisted device falls through to the exact same deterministic
 * percentage bucketing as before — this function is a strict superset of `assignRollout`'s
 * behavior when `allowlistedDeviceIds` is empty.
 */
export function isReleaseAvailableToDevice(
  deviceId: string,
  releaseId: string,
  rolloutPercentage: number,
  allowlistedDeviceIds: readonly string[],
): boolean {
  if (allowlistedDeviceIds.includes(deviceId)) return true;
  return assignRollout(deviceId, releaseId, rolloutPercentage);
}
