import { db, releases } from "@beacon/db";
import { createBundleDiff, sha256Hex } from "@beacon/core";
import { storage } from "./storage.js";

// Shared by both packages/server/src/routes/releases.ts's `promote` endpoint (operator-initiated,
// a different channel) and its `rollback` endpoint's self-healing (system-initiated, the SAME
// channel) — see deviceApi.ts's crash-triggered auto-rollback for the other caller of
// `autoHealRollback`. Pulled into its own module specifically so both routes files can import it
// without one depending on the other.

type ReleaseRow = typeof releases.$inferSelect;

/**
 * Copies an already-uploaded, already-signed release's exact bytes into a channel — the shared
 * core of both `promote` (a different channel, operator-initiated) and `autoHealRollback` below
 * (the SAME channel, system-initiated). Neither caller re-uploads anything: this fetches the
 * source bundle straight from storage and re-persists those same bytes under the target channel's
 * own label sequence.
 *
 * What's genuinely NEW work on every call, not just copied: the binary diff
 * (`@beacon/core/delta.ts`) is always relative to the *target* channel's own previous release,
 * which may be a different lineage of bytes than the source's — so this can't just copy the
 * source's diff too. `bundleHash` is recomputed (not copied) as a cheap defensive check that the
 * bytes read back from storage are genuinely what they claim to be. `signature`, however, IS
 * copied verbatim: Ed25519 signatures are deterministic over the exact message bytes, and since
 * those bytes are unchanged, the original signature still verifies correctly on-device regardless
 * of which channel or how many hops it travelled through to get there.
 *
 * Throws if the source bundle is no longer retrievable from storage — callers decide how to
 * surface that (an HTTP error for an operator-initiated promote; a silent no-op for the
 * best-effort automatic recovery path, where there's no request to fail).
 */
export async function copyReleaseIntoChannel(
  appId: string,
  source: Pick<ReleaseRow, "id" | "channelId" | "label" | "targetAppVersion" | "signature" | "isMandatory" | "description">,
  targetChannelId: string,
  opts: {
    rolloutPercentage: number;
    createdByUserId: string | null;
    description?: string | null;
    /** Defaults to "active". The `promote` route passes "pending_approval" when the target
     *  channel requires it — an operator promoting into a gated channel is exactly the thing the
     *  gate exists for, same as a fresh deploy there. `autoHealRollback` below never overrides
     *  this: self-healing restores known-good bytes into a channel that already trusted them, so
     *  gating it would only delay recovery from an active incident for no safety benefit. */
    status?: "active" | "pending_approval";
  },
): Promise<ReleaseRow> {
  const sourceBundle = await storage.download(`${appId}/${source.channelId}/${source.label}/bundle.js`);
  const bundleHash = sha256Hex(sourceBundle);

  const previousInTarget = await db.query.releases.findFirst({
    where: (t, { eq: eqFn }) => eqFn(t.channelId, targetChannelId),
    orderBy: (t, { desc: descFn }) => descFn(t.label),
  });
  const nextLabel = (previousInTarget?.label ?? 0) + 1;

  let diffFromReleaseId: string | null = null;
  let diffUrl: string | null = null;
  let diffSize: number | null = null;
  if (previousInTarget) {
    try {
      const oldBundle = await storage.download(`${appId}/${targetChannelId}/${previousInTarget.label}/bundle.js`);
      const patch = createBundleDiff(oldBundle, sourceBundle);
      if (patch.length < sourceBundle.length * 0.9) {
        const diffKey = `${appId}/${targetChannelId}/${nextLabel}/diff-from-${previousInTarget.label}.patch`;
        const uploaded = await storage.upload(diffKey, patch, "application/octet-stream");
        diffFromReleaseId = previousInTarget.id;
        diffUrl = uploaded.url;
        diffSize = patch.length;
      }
    } catch {
      // Previous bundle in the target channel not retrievable — ship a full bundle, no diff.
    }
  }

  const bundleKey = `${appId}/${targetChannelId}/${nextLabel}/bundle.js`;
  const { url: bundleUrl } = await storage.upload(bundleKey, sourceBundle, "application/javascript");

  const [copy] = await db
    .insert(releases)
    .values({
      channelId: targetChannelId,
      label: nextLabel,
      targetAppVersion: source.targetAppVersion,
      bundleUrl,
      bundleHash,
      bundleSize: sourceBundle.length,
      diffFromReleaseId,
      diffUrl,
      diffSize,
      signature: source.signature,
      isMandatory: source.isMandatory,
      rolloutPercentage: opts.rolloutPercentage,
      status: opts.status ?? "active",
      description: opts.description !== undefined ? opts.description : source.description,
      createdByUserId: opts.createdByUserId,
      promotedFromReleaseId: source.id,
      promotedAt: (opts.status ?? "active") === "active" && opts.rolloutPercentage > 0 ? new Date() : null,
    })
    .returning();
  return copy;
}

/**
 * Self-healing rollback — the reason this is more than "stop serving the bad release". Rolling a
 * release back only changes what the server offers to devices that haven't checked in yet; a
 * device that already applied the bad release stays on it forever otherwise, because
 * `check-for-update` only ever offers releases with `label > currentLabel` — the bad release's
 * label is already higher than anything genuinely older, so there is nothing left to "roll back
 * to" from the server's point of view without a NEW, higher-labeled release to offer.
 *
 * So: find the most recent still-`active` release in the same channel with a lower label (the
 * last version known to be good), and — if its bundle is still in storage — re-ship its exact
 * bytes as a brand new release at 100% rollout. Devices already stuck on the bad build see this
 * as a completely ordinary update on their very next check and self-heal with zero manual
 * redeploy. Best-effort: returns `null` (never throws) if there's nothing to recover to (e.g. this
 * was the channel's first-ever release) or the last-good bundle is no longer retrievable —
 * callers should treat a `null` as "rollback still happened, just couldn't auto-recover devices".
 *
 * Called from two places: `releases.ts`'s `POST /releases/:id/rollback` (an operator clicked
 * "Rollback") and `deviceApi.ts`'s `crash_detected` handler (the server's own crash-rate evaluator
 * decided to roll back automatically) — a crash-triggered rollback benefits from this exactly as
 * much as a manual one; devices don't care which path decided the release was bad.
 */
export async function autoHealRollback(
  appId: string,
  channelId: string,
  rolledBack: Pick<ReleaseRow, "id" | "label">,
  createdByUserId: string | null,
): Promise<ReleaseRow | null> {
  const lastGood = await db.query.releases.findFirst({
    where: (t, { and: andFn, eq: eqFn, lt, ne }) =>
      andFn(eqFn(t.channelId, channelId), eqFn(t.status, "active"), lt(t.label, rolledBack.label), ne(t.id, rolledBack.id)),
    orderBy: (t, { desc: descFn }) => descFn(t.label),
  });
  if (!lastGood) return null;

  try {
    return await copyReleaseIntoChannel(appId, lastGood, channelId, {
      rolloutPercentage: 100,
      createdByUserId,
      description:
        `Automatic recovery after rolling back release #${rolledBack.label} — re-ships release ` +
        `#${lastGood.label}'s exact bytes so devices already on the rolled-back build self-heal ` +
        "on their next check, with no manual redeploy.",
    });
  } catch {
    return null;
  }
}
