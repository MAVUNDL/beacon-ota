/**
 * Auto-ramp: an operator sets a release's rollout percentage to climb from its current value to a
 * target over a fixed duration, instead of manually coming back to bump `rolloutPercentage` at
 * 10% -> 50% -> 100%. Nothing in this codebase (or, per the Stallion product tour this project was
 * compared against, that competitor either) does this automatically — every existing OTA-update
 * tool's rollout is either a single number an operator edits by hand, or an all-at-once switch.
 *
 * Deliberately linear, not stepped or eased: a release ramping from 10% to 100% over 2 hours should
 * be at roughly 55% at the 1-hour mark, not jump in discrete increments — smoother for
 * `packages/core/src/autoRollback.ts`'s crash-rate sampling, which wants a steadily growing
 * population rather than sudden jumps that make a crash spike hard to attribute to "the last bump"
 * versus "just more users".
 */

export interface RolloutRampState {
  fromPercentage: number;
  toPercentage: number;
  durationMs: number;
  startedAt: Date;
}

/**
 * The rollout percentage a ramp should currently be at, given `now`. Clamped to `[from, to]`
 * (inclusive) regardless of ramp direction — a ramp can decrease as well as increase, e.g. backing
 * off from 50% to 20% without a full rollback. Reaches `toPercentage` exactly at
 * `startedAt + durationMs`, not asymptotically — a ramp scheduler tick after that point should
 * treat the ramp as complete and stop recomputing it (see `isRampComplete`).
 */
export function computeRampedPercentage(ramp: RolloutRampState, now: Date): number {
  const elapsedMs = now.getTime() - ramp.startedAt.getTime();
  if (elapsedMs <= 0) return ramp.fromPercentage;
  if (elapsedMs >= ramp.durationMs) return ramp.toPercentage;

  const progress = elapsedMs / ramp.durationMs;
  const raw = ramp.fromPercentage + (ramp.toPercentage - ramp.fromPercentage) * progress;
  return Math.round(raw);
}

/** Whether a ramp has finished — `now` is at or past `startedAt + durationMs`. */
export function isRampComplete(ramp: Pick<RolloutRampState, "startedAt" | "durationMs">, now: Date): boolean {
  return now.getTime() >= ramp.startedAt.getTime() + ramp.durationMs;
}
