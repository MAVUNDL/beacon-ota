import { Hono } from "hono";
import { z } from "zod";
import { zValidator } from "@hono/zod-validator";
import { and, eq, sql } from "drizzle-orm";
import { db, releases, deploymentEvents } from "@beacon/db";
import { createBundleDiff, isValidRange, sha256Hex, signBundle } from "@beacon/core";
import { decryptPrivateKey } from "../lib/masterKey.js";
import { storage } from "../lib/storage.js";

// Auth: requireSession is applied in index.ts against this router's concrete mount patterns
// ("/channels/*", "/releases/*") directly on the top-level app — see index.ts's comment for why
// a `"*"` on this router mounted at "/" isn't safely scoped by Hono and leaked into siblings.
export const releaseRoutes = new Hono();

/** Loads a channel and confirms it (via its app) belongs to the caller's org. Returns null if not. */
async function loadOwnedChannel(channelId: string, orgId: string) {
  const channel = await db.query.channels.findFirst({ where: (t, { eq: eqFn }) => eqFn(t.id, channelId) });
  if (!channel) return null;
  const app = await db.query.apps.findFirst({
    where: (t, { eq: eqFn, and: andFn }) => andFn(eqFn(t.id, channel.appId), eqFn(t.orgId, orgId)),
  });
  if (!app) return null;
  return { channel, app };
}

/** Loads a release and confirms it (via channel -> app) belongs to the caller's org. */
async function loadOwnedRelease(releaseId: string, orgId: string) {
  const release = await db.query.releases.findFirst({ where: (t, { eq: eqFn }) => eqFn(t.id, releaseId) });
  if (!release) return null;
  const owned = await loadOwnedChannel(release.channelId, orgId);
  if (!owned) return null;
  return { release, ...owned };
}

/** Strips a joined `createdBy: {name}` down to a flat `authorName`, never leaking the rest of the
 *  users row (the same class of bug as the earlier `GET /apps` private-key leak — see that fix's
 *  commit). `with: { createdBy: { columns: { name: true } } }` already limits the join to just
 *  `name` at the query level; this only reshapes the response, it isn't the only safety net. */
function withAuthorName<T extends { createdBy: { name: string } | null }>(
  release: T,
): Omit<T, "createdBy"> & { authorName: string | null } {
  const { createdBy, ...rest } = release;
  return { ...rest, authorName: createdBy?.name ?? null };
}

releaseRoutes.get("/channels/:channelId/releases", async (c) => {
  const owned = await loadOwnedChannel(c.req.param("channelId"), c.get("orgId"));
  if (!owned) return c.json({ error: "Not found" }, 404);

  const rows = await db.query.releases.findMany({
    where: (t, { eq: eqFn }) => eqFn(t.channelId, owned.channel.id),
    orderBy: (t, { desc: descFn }) => descFn(t.label),
    limit: Math.min(Number(c.req.query("limit") ?? 50), 200),
    with: { createdBy: { columns: { name: true } } },
  });
  return c.json({ releases: rows.map(withAuthorName) });
});

const CreateReleaseSchema = z.object({
  targetAppVersion: z.string().default("*"),
  isMandatory: z
    .string()
    .optional()
    .transform((v) => v === "true"),
  rolloutPercentage: z
    .string()
    .optional()
    .transform((v) => (v ? Math.max(0, Math.min(100, Number(v))) : 10)),
  description: z.string().optional(),
});

releaseRoutes.post("/channels/:channelId/releases", async (c) => {
  const owned = await loadOwnedChannel(c.req.param("channelId"), c.get("orgId"));
  if (!owned) return c.json({ error: "Not found" }, 404);

  const body = await c.req.parseBody();
  const bundleFile = body["bundle"];
  if (!(bundleFile instanceof File)) {
    return c.json({ error: "Missing `bundle` file in multipart form body" }, 400);
  }

  const parsed = CreateReleaseSchema.safeParse(body);
  if (!parsed.success) return c.json({ error: parsed.error.flatten() }, 400);
  const { targetAppVersion, isMandatory, rolloutPercentage, description } = parsed.data;

  if (!isValidRange(targetAppVersion)) {
    return c.json({ error: `Invalid semver range: ${targetAppVersion}` }, 400);
  }

  const newBundle = Buffer.from(await bundleFile.arrayBuffer());
  const bundleHash = sha256Hex(newBundle);

  const previousRelease = await db.query.releases.findFirst({
    where: (t, { eq: eqFn }) => eqFn(t.channelId, owned.channel.id),
    orderBy: (t, { desc: descFn }) => descFn(t.label),
  });
  const nextLabel = (previousRelease?.label ?? 0) + 1;

  const privateKeyPem = owned.app.signingPrivateKeyEncrypted
    ? decryptPrivateKey(owned.app.signingPrivateKeyEncrypted)
    : null;
  const signature = privateKeyPem ? signBundle(privateKeyPem, newBundle) : null;

  const bundleKey = `${owned.app.id}/${owned.channel.id}/${nextLabel}/bundle.js`;
  const { url: bundleUrl } = await storage.upload(bundleKey, newBundle, "application/javascript");

  // Patch updates: diff against the immediately preceding release's bundle so devices already on
  // that release can download a small patch instead of the full bundle (see @beacon/core/delta.ts).
  let diffFromReleaseId: string | null = null;
  let diffUrl: string | null = null;
  let diffSize: number | null = null;

  if (previousRelease) {
    try {
      const oldBundle = await storage.download(
        `${owned.app.id}/${owned.channel.id}/${previousRelease.label}/bundle.js`,
      );
      const patch = createBundleDiff(oldBundle, newBundle);
      // Only keep the diff if it's meaningfully smaller than shipping the full bundle again.
      if (patch.length < newBundle.length * 0.9) {
        const diffKey = `${owned.app.id}/${owned.channel.id}/${nextLabel}/diff-from-${previousRelease.label}.patch`;
        const uploaded = await storage.upload(diffKey, patch, "application/octet-stream");
        diffFromReleaseId = previousRelease.id;
        diffUrl = uploaded.url;
        diffSize = patch.length;
      }
    } catch {
      // Previous bundle not retrievable (e.g. deleted from storage) — ship a full bundle, no diff.
    }
  }

  const [release] = await db
    .insert(releases)
    .values({
      channelId: owned.channel.id,
      label: nextLabel,
      targetAppVersion,
      bundleUrl,
      bundleHash,
      bundleSize: newBundle.length,
      diffFromReleaseId,
      diffUrl,
      diffSize,
      signature,
      isMandatory: isMandatory ?? false,
      rolloutPercentage,
      status: "active",
      description: description ?? null,
      createdByUserId: c.get("session").userId,
      promotedAt: rolloutPercentage > 0 ? new Date() : null,
    })
    .returning();

  return c.json({ release }, 201);
});

releaseRoutes.get("/releases/:releaseId", async (c) => {
  const owned = await loadOwnedRelease(c.req.param("releaseId"), c.get("orgId"));
  if (!owned) return c.json({ error: "Not found" }, 404);

  const withAuthor = await db.query.releases.findFirst({
    where: (t, { eq: eqFn }) => eqFn(t.id, owned.release.id),
    with: { createdBy: { columns: { name: true } } },
  });
  return c.json({ release: withAuthor ? withAuthorName(withAuthor) : owned.release });
});

const UpdateReleaseSchema = z.object({
  rolloutPercentage: z.number().int().min(0).max(100).optional(),
  status: z.enum(["active", "paused", "rolled_back", "disabled"]).optional(),
  description: z.string().optional(),
});

releaseRoutes.patch("/releases/:releaseId", zValidator("json", UpdateReleaseSchema), async (c) => {
  const owned = await loadOwnedRelease(c.req.param("releaseId"), c.get("orgId"));
  if (!owned) return c.json({ error: "Not found" }, 404);

  const patch = c.req.valid("json");
  const [updated] = await db
    .update(releases)
    .set({
      ...patch,
      promotedAt: patch.rolloutPercentage && patch.rolloutPercentage > 0 ? new Date() : owned.release.promotedAt,
    })
    .where(eq(releases.id, owned.release.id))
    .returning();

  return c.json({ release: updated });
});

const PromoteReleaseSchema = z.object({
  targetChannelId: z.string().uuid(),
  rolloutPercentage: z.number().int().min(0).max(100).optional(),
});

/**
 * Copies an already-uploaded, already-signed release into a *different* channel of the same app
 * — e.g. "this exact build passed staging, ship the identical bytes to production" — without
 * asking the caller to re-upload the bundle file. The signed artifact is what was actually tested;
 * re-uploading it under a different label would mean re-testing zero new bytes but still trusting
 * the CLI/CI pipeline to hand back the exact same file untouched. This endpoint removes that
 * re-upload step entirely: it fetches the source release's bundle straight from storage and
 * re-persists those same bytes under the target channel's own label sequence.
 *
 * What's genuinely NEW work here, not just copied: the binary diff (`@beacon/core/delta.ts`) is
 * always relative to the *target* channel's own previous release, which is very likely a
 * different lineage of bytes than the source channel's — so promoting can't simply also copy the
 * source's diff. `bundleHash` is recomputed too (not copied) as a cheap defensive check that the
 * bytes read back from storage are genuinely what they claim to be. `signature`, however, IS
 * copied verbatim: Ed25519 signatures are deterministic over the exact message bytes, and since
 * those bytes are unchanged, the original signature still verifies correctly on-device — the
 * client's Ed25519 check never even sees which channel it came from.
 */
releaseRoutes.post("/releases/:releaseId/promote", zValidator("json", PromoteReleaseSchema), async (c) => {
  const owned = await loadOwnedRelease(c.req.param("releaseId"), c.get("orgId"));
  if (!owned) return c.json({ error: "Not found" }, 404);

  const { targetChannelId, rolloutPercentage } = c.req.valid("json");
  const targetChannel = await db.query.channels.findFirst({
    where: (t, { eq: eqFn }) => eqFn(t.id, targetChannelId),
  });
  if (!targetChannel || targetChannel.appId !== owned.app.id) {
    return c.json({ error: "Target channel not found in this app" }, 404);
  }
  if (targetChannel.id === owned.channel.id) {
    return c.json(
      { error: "Release is already in this channel — use PATCH /releases/:id to change its rollout instead" },
      400,
    );
  }

  let sourceBundle: Buffer;
  try {
    sourceBundle = await storage.download(`${owned.app.id}/${owned.channel.id}/${owned.release.label}/bundle.js`);
  } catch {
    return c.json({ error: "Source release's bundle is no longer available in storage" }, 409);
  }
  const bundleHash = sha256Hex(sourceBundle);

  const previousInTarget = await db.query.releases.findFirst({
    where: (t, { eq: eqFn }) => eqFn(t.channelId, targetChannel.id),
    orderBy: (t, { desc: descFn }) => descFn(t.label),
  });
  const nextLabel = (previousInTarget?.label ?? 0) + 1;

  let diffFromReleaseId: string | null = null;
  let diffUrl: string | null = null;
  let diffSize: number | null = null;
  if (previousInTarget) {
    try {
      const oldBundle = await storage.download(
        `${owned.app.id}/${targetChannel.id}/${previousInTarget.label}/bundle.js`,
      );
      const patch = createBundleDiff(oldBundle, sourceBundle);
      if (patch.length < sourceBundle.length * 0.9) {
        const diffKey = `${owned.app.id}/${targetChannel.id}/${nextLabel}/diff-from-${previousInTarget.label}.patch`;
        const uploaded = await storage.upload(diffKey, patch, "application/octet-stream");
        diffFromReleaseId = previousInTarget.id;
        diffUrl = uploaded.url;
        diffSize = patch.length;
      }
    } catch {
      // Previous bundle in the target channel not retrievable — ship a full bundle, no diff.
    }
  }

  const bundleKey = `${owned.app.id}/${targetChannel.id}/${nextLabel}/bundle.js`;
  const { url: bundleUrl } = await storage.upload(bundleKey, sourceBundle, "application/javascript");

  const rollout = rolloutPercentage ?? 0;
  const [promoted] = await db
    .insert(releases)
    .values({
      channelId: targetChannel.id,
      label: nextLabel,
      targetAppVersion: owned.release.targetAppVersion,
      bundleUrl,
      bundleHash,
      bundleSize: sourceBundle.length,
      diffFromReleaseId,
      diffUrl,
      diffSize,
      signature: owned.release.signature,
      isMandatory: owned.release.isMandatory,
      rolloutPercentage: rollout,
      status: "active",
      description: owned.release.description,
      createdByUserId: c.get("session").userId,
      promotedFromReleaseId: owned.release.id,
      promotedAt: rollout > 0 ? new Date() : null,
    })
    .returning();

  return c.json({ release: promoted }, 201);
});

releaseRoutes.post("/releases/:releaseId/rollback", async (c) => {
  const owned = await loadOwnedRelease(c.req.param("releaseId"), c.get("orgId"));
  if (!owned) return c.json({ error: "Not found" }, 404);

  const [updated] = await db
    .update(releases)
    .set({ status: "rolled_back", rolloutPercentage: 0 })
    .where(eq(releases.id, owned.release.id))
    .returning();

  await db.insert(deploymentEvents).values({
    releaseId: owned.release.id,
    deviceId: "__server__",
    eventType: "rollback_manual",
    metadata: {},
  });

  return c.json({ release: updated });
});

releaseRoutes.get("/releases/:releaseId/analytics", async (c) => {
  const owned = await loadOwnedRelease(c.req.param("releaseId"), c.get("orgId"));
  if (!owned) return c.json({ error: "Not found" }, 404);

  const eventCounts = await db
    .select({ eventType: deploymentEvents.eventType, count: sql<number>`count(*)::int` })
    .from(deploymentEvents)
    .where(eq(deploymentEvents.releaseId, owned.release.id))
    .groupBy(deploymentEvents.eventType);

  const adoptionByDay = await db
    .select({
      day: sql<string>`date_trunc('day', ${deploymentEvents.createdAt})::date::text`,
      count: sql<number>`count(*)::int`,
    })
    .from(deploymentEvents)
    .where(and(eq(deploymentEvents.releaseId, owned.release.id), eq(deploymentEvents.eventType, "apply_success")))
    .groupBy(sql`1`)
    .orderBy(sql`1`);

  const successCount = eventCounts.find((r) => r.eventType === "apply_success")?.count ?? 0;
  const crashCount = eventCounts.find((r) => r.eventType === "crash_detected")?.count ?? 0;
  const failCount = eventCounts.find((r) => r.eventType === "apply_fail")?.count ?? 0;
  const sample = successCount + crashCount;
  const crashRate = sample > 0 ? crashCount / sample : 0;

  return c.json({
    releaseId: owned.release.id,
    eventCounts,
    adoptionByDay,
    summary: {
      installSuccessCount: successCount,
      installFailCount: failCount,
      crashCount,
      crashRate,
    },
  });
});
