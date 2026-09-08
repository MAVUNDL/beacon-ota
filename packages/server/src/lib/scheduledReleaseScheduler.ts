import { and, eq } from "drizzle-orm";
import { db, releases } from "@beacon/db";

/**
 * The background half of scheduled releases: a release uploaded now but meant to go live later
 * (`beacon deploy --activate-at <ISO time>`, or the dashboard's "New release" dialog) is created
 * as `status: "scheduled"` — invisible to every device, exactly like "pending_approval" — with
 * `scheduledActivationAt` set. This tick is what actually flips it to "active" once that time
 * passes; nothing else does. Split into two exports for the same reason
 * `rolloutRampScheduler.ts` is: so tests can exercise the DB-mutating tick directly, synchronously,
 * without waiting on a real interval timer.
 */

export async function runScheduledReleaseTick(now: Date = new Date()): Promise<void> {
  const due = await db.query.releases.findMany({
    where: (t, { and: andFn, eq: eqFn, lte: lteFn }) => andFn(eqFn(t.status, "scheduled"), lteFn(t.scheduledActivationAt, now)),
  });

  for (const release of due) {
    await db
      .update(releases)
      .set({
        status: "active",
        scheduledActivationAt: null,
        promotedAt: release.rolloutPercentage > 0 ? now : release.promotedAt,
      })
      // `eq(status, "scheduled")` here too (not just in the SELECT above) as the same
      // optimistic-concurrency guard the crash-rollback path uses — if something else already
      // moved this release off "scheduled" between the query and this update (a manual PATCH
      // landing in the same instant), this simply becomes a no-op rather than clobbering it.
      .where(and(eq(releases.id, release.id), eq(releases.status, "scheduled")));
  }
}

export function startScheduledReleaseScheduler(intervalMs = 30_000): () => void {
  const timer = setInterval(() => {
    runScheduledReleaseTick().catch((err) => {
      console.error("scheduledReleaseScheduler tick failed:", err);
    });
  }, intervalMs);
  timer.unref?.();
  return () => clearInterval(timer);
}
