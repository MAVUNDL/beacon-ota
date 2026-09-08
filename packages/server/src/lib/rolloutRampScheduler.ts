import { eq } from "drizzle-orm";
import { db, releases } from "@beacon/db";
import { computeRampedPercentage, isRampComplete } from "@beacon/core";

/**
 * The background half of scheduled rollout ramps (see `@beacon/core`'s `rolloutRamp.ts` for the
 * pure math, and `packages/server/src/routes/releases.ts`'s `POST/DELETE /releases/:id/ramp` for
 * where a ramp is started/cancelled). Split into two exports specifically so tests can exercise
 * the actual DB-mutating tick directly, synchronously, without waiting on a real interval timer:
 *
 * - `runRolloutRampTick()`: does one pass over every release with an active ramp, recomputes and
 *   persists `rolloutPercentage`, and clears the ramp fields once complete.
 * - `startRolloutRampScheduler(intervalMs)`: the actual `setInterval` wrapper, called once from
 *   `index.ts` — guarded by the same `isMainModule` check that guards `serve()`, so importing
 *   `app` for integration tests never also starts a real background interval nothing asked for.
 */

export async function runRolloutRampTick(now: Date = new Date()): Promise<void> {
  const ramping = await db.query.releases.findMany({
    where: (t, { isNotNull: isNotNullFn }) => isNotNullFn(t.rampStartedAt),
  });

  for (const release of ramping) {
    // All four ramp fields are set together (releases.ts's POST /ramp) and cleared together
    // (below, or DELETE /ramp) — `rampStartedAt IS NOT NULL` in the WHERE above is the only one
    // that needs checking, but TypeScript can't know that from the query alone, hence the guard.
    if (release.rampFromPercentage == null || release.rampToPercentage == null || release.rampDurationMs == null || release.rampStartedAt == null) {
      continue;
    }

    const ramp = {
      fromPercentage: release.rampFromPercentage,
      toPercentage: release.rampToPercentage,
      durationMs: release.rampDurationMs,
      startedAt: release.rampStartedAt,
    };
    const nextPercentage = computeRampedPercentage(ramp, now);
    const complete = isRampComplete(ramp, now);

    await db
      .update(releases)
      .set({
        rolloutPercentage: nextPercentage,
        ...(complete
          ? { rampFromPercentage: null, rampToPercentage: null, rampDurationMs: null, rampStartedAt: null }
          : {}),
      })
      .where(eq(releases.id, release.id));
  }
}

export function startRolloutRampScheduler(intervalMs = 30_000): () => void {
  const timer = setInterval(() => {
    runRolloutRampTick().catch((err) => {
      // A single tick's DB error must never crash the whole server process — log and let the
      // next tick (30s later, by default) try again.
      console.error("rolloutRampScheduler tick failed:", err);
    });
  }, intervalMs);
  // Doesn't hold the process open on its own if everything else has already shut down (e.g. a
  // graceful-shutdown path calling process.exit while a tick is scheduled but not yet due).
  timer.unref?.();
  return () => clearInterval(timer);
}
