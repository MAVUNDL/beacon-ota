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
