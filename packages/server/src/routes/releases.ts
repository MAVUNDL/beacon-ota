import { Hono } from "hono";
import { z } from "zod";
import { zValidator } from "@hono/zod-validator";
import { and, bundlingDb, releases, deploymentEvents, eq, insertReturning, sql, systemDb, updateReturning } from "@beacon/db";
import { createBundleDiff, isValidRange, sha256Hex, signBundle } from "@beacon/core";
import type { SessionClaims } from "../auth.js";
import { env } from "../env.js";
import { decryptPrivateKey, decryptSecret } from "../lib/masterKey.js";
import { storage } from "../lib/storage.js";
import { autoHealRollback, copyReleaseIntoChannel } from "../lib/releaseRecovery.js";
import { addToAllowlist, getAllowlistedDeviceIds, removeFromAllowlist } from "../lib/rolloutRules.js";
import { notifyRollback } from "../lib/webhooks.js";
import { computeBundleDiff, findComparisonRelease } from "../lib/bundleDiff.js";
import { computeSourceDiff } from "../lib/sourceDiff.js";
import { CLEARED_RAMP_FIELDS } from "../lib/rolloutRampScheduler.js";
import { hasBlockingFindings, scanForSecrets } from "../lib/secretScan.js";
import { listAuditLog, recordAuditEvent } from "../lib/auditLog.js";
import { postCommitStatus } from "../lib/github.js";

// Auth: requireSession is applied in index.ts against this router's concrete mount patterns
// ("/channels/*", "/releases/*") directly on the top-level app — see index.ts's comment for why
// a `"*"` on this router mounted at "/" isn't safely scoped by Hono and leaked into siblings.
export const releaseRoutes = new Hono();

/** Loads a channel and confirms it (via its app) belongs to the caller's org. Returns null if not. */
async function loadOwnedChannel(channelId: string, orgId: string) {
  const channel = await bundlingDb.query.channels.findFirst({ where: (t, { eq: eqFn }) => eqFn(t.id, channelId) });
  if (!channel) return null;
  const app = await bundlingDb.query.apps.findFirst({
    where: (t, { eq: eqFn, and: andFn }) => andFn(eqFn(t.id, channel.appId), eqFn(t.orgId, orgId)),
  });
  if (!app) return null;
  return { channel, app };
}

/** Loads a release and confirms it (via channel -> app) belongs to the caller's org. */
async function loadOwnedRelease(releaseId: string, orgId: string) {
  const release = await bundlingDb.query.releases.findFirst({ where: (t, { eq: eqFn }) => eqFn(t.id, releaseId) });
  if (!release) return null;
  const owned = await loadOwnedChannel(release.channelId, orgId);
  if (!owned) return null;
  return { release, ...owned };
}

/** Attaches a flat `authorName` looked up from the System DB by `createdByUserId` — releases live
 *  in the Bundling DB and `createdByUserId` is a soft reference (see `schema/bundling/postgres.ts`'s
 *  doc comment), so this can't be a single relational `with: { createdBy: {...} }` query the way it
 *  could before the system/bundling split; only `name` is ever selected, never the rest of the
 *  users row (the same class of care as the earlier `GET /apps` private-key leak). Batched — one
 *  query for however many releases are being returned, not one per release.
 *
 *  Also attaches `authorIsSelf`, computed here against the real `createdByUserId` before it gets
 *  stripped from the response below — the dashboard needs "is this my own release" (to disable the
 *  Approve/Reject buttons and explain why) but must never be handed `createdByUserId` itself to
 *  compare client-side, since that's exactly the private-key-leak class of care mentioned above.
 *  `currentUserId` is `null` for a request authenticated by a CI deploy key rather than a dashboard
 *  session (see auth.ts's `requireSessionOrCiKey`) — no human is behind it, so nothing can be "its
 *  own release". */
async function attachAuthorNames<T extends { createdByUserId: string | null }>(
  rows: T[],
  currentUserId: string | null,
): Promise<(Omit<T, "createdByUserId"> & { authorName: string | null; authorIsSelf: boolean })[]> {
  const userIds = [...new Set(rows.map((r) => r.createdByUserId).filter((id): id is string => id !== null))];
  const authors = userIds.length
    ? await systemDb.query.users.findMany({ where: (t, { inArray }) => inArray(t.id, userIds), columns: { id: true, name: true } })
    : [];
  const nameById = new Map(authors.map((a) => [a.id, a.name]));
  return rows.map(({ createdByUserId, ...rest }) => ({
    ...rest,
    authorName: createdByUserId ? (nameById.get(createdByUserId) ?? null) : null,
    authorIsSelf: createdByUserId != null && createdByUserId === currentUserId,
  }));
}

async function attachAuthorName<T extends { createdByUserId: string | null }>(
  row: T,
  currentUserId: string | null,
): Promise<Omit<T, "createdByUserId"> & { authorName: string | null; authorIsSelf: boolean }> {
  const [withName] = await attachAuthorNames([row], currentUserId);
  return withName;
}

releaseRoutes.get("/channels/:channelId/releases", async (c) => {
  const owned = await loadOwnedChannel(c.req.param("channelId"), c.get("orgId"));
  if (!owned) return c.json({ error: "Not found" }, 404);

  const rows = await bundlingDb.query.releases.findMany({
    where: (t, { eq: eqFn }) => eqFn(t.channelId, owned.channel.id),
    orderBy: (t, { desc: descFn }) => descFn(t.label),
    limit: Math.min(Number(c.req.query("limit") ?? 50), 200),
  });
  // This route is dual-auth (see index.ts's `/channels/*` comment) — a CI deploy key request has
  // no `session` set at all, not just an empty one.
  const currentUserId = (c.get("session") as SessionClaims | undefined)?.userId ?? null;
  return c.json({ releases: await attachAuthorNames(rows, currentUserId) });
});

/** Every release across every channel of an app, newest first — for the dashboard's "compare to
 *  any release" picker (a release's own channel-scoped list doesn't let you compare e.g. a
 *  staging release against what's currently live in production). Channel name is joined in since
 *  labels are only unique per-channel, not per-app. */
releaseRoutes.get("/apps/:appId/releases", async (c) => {
  const app = await bundlingDb.query.apps.findFirst({
    where: (t, { eq: eqFn, and: andFn }) => andFn(eqFn(t.id, c.req.param("appId")), eqFn(t.orgId, c.get("orgId"))),
  });
  if (!app) return c.json({ error: "Not found" }, 404);

  const appChannels = await bundlingDb.query.channels.findMany({ where: (t, { eq: eqFn }) => eqFn(t.appId, app.id) });
  const channelById = new Map(appChannels.map((ch) => [ch.id, ch.name]));

  const rows = await bundlingDb.query.releases.findMany({
    where: (t, { inArray }) => inArray(t.channelId, appChannels.map((ch) => ch.id)),
    orderBy: (t, { desc: descFn }) => descFn(t.createdAt),
    limit: Math.min(Number(c.req.query("limit") ?? 100), 500),
  });
  const withAuthors = await attachAuthorNames(rows, c.get("session").userId);
  return c.json({
    releases: withAuthors.map((r) => ({ ...r, channelName: channelById.get(r.channelId) ?? null })),
  });
});

// 1 MB — generous for a real OTA-sized change (a handful of files) while bounding the worst case
// of an oversized local diff riding along on every future fetch of this release. Sized for
// *full-file* context, not just a few lines around each change (the CLI captures the whole file
// per changed path so it's fully scrollable, not a fragment — see deploy.ts's
// FULL_FILE_CONTEXT_LINES and sourceDiff.ts's doc comment for the full rationale). Keep this in
// lockstep with the CLI's own client-side cap (packages/cli/src/commands/deploy.ts).
const MAX_SOURCE_PATCH_BYTES = 1024 * 1024;

// 4 MB — the CLI caps the raw text at 3 MB (deploy.ts's MAX_PROJECT_FILES_BYTES) before
// JSON-encoding it; JSON's quoting/escaping overhead can inflate that somewhat, so this stays a
// little above the client's own cap rather than rejecting a legitimately-capped payload.
const MAX_PROJECT_FILES_JSON_BYTES = 4 * 1024 * 1024;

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
  // Real source, not the bundle — see sourceDiff.ts. Both best-effort and both optional: most
  // releases (anything not deployed via a git checkout, or deployed before this existed) simply
  // won't have them.
  commitSha: z.string().trim().min(1).max(64).optional(),
  sourcePatch: z.string().max(MAX_SOURCE_PATCH_BYTES).optional(),
  // The whole project at this commit, not just what changed — see projectFilesStorageKey's doc
  // comment below. JSON-encoded array of {path, size, binary, content}, built client-side by
  // `beacon deploy` (packages/cli/src/commands/deploy.ts's computeProjectFilesSnapshot).
  projectFiles: z.string().max(MAX_PROJECT_FILES_JSON_BYTES).optional(),
  // Overrides a high-severity secret-scan block — see secretScan.ts. Deliberately opt-in and
  // explicit (never a default), the same way GitHub's push protection requires an explicit
  // "allow" rather than silently accepting a flagged secret.
  ignoreSecretWarnings: z
    .string()
    .optional()
    .transform((v) => v === "true"),
  // ISO 8601 — when set and in the future, the release starts as "scheduled" (invisible to every
  // device, same mechanism as "pending_approval") and a background tick
  // (scheduledReleaseScheduler.ts) flips it to "active" automatically once this time passes.
  // Ignored (treated as "activate immediately") if it's already in the past.
  activateAt: z.string().datetime().optional(),
});

releaseRoutes.post("/channels/:channelId/releases", async (c) => {
  const owned = await loadOwnedChannel(c.req.param("channelId"), c.get("orgId"));
  if (!owned) return c.json({ error: "Not found" }, 404);

  // Genuinely absent (not just falsy) when this request was authenticated by a CI-scoped deploy
  // key rather than a dashboard session — see auth.ts's `requireSessionOrCiKey`. Every attribution
  // below (`createdByUserId`, the audit log's `actorUserId`) falls back to `null`, the same
  // "system-initiated, not a missing value" convention already used for a crash-triggered
  // auto-rollback — a CI pipeline is exactly as much "not a human at a keyboard" as that is.
  const session = c.get("session") as SessionClaims | undefined;
  const ciKeyName = c.get("ciKeyName") as string | undefined;

  const body = await c.req.parseBody();
  const bundleFile = body["bundle"];
  if (!(bundleFile instanceof File)) {
    return c.json({ error: "Missing `bundle` file in multipart form body" }, 400);
  }

  const parsed = CreateReleaseSchema.safeParse(body);
  if (!parsed.success) return c.json({ error: parsed.error.flatten() }, 400);
  const {
    targetAppVersion,
    isMandatory,
    rolloutPercentage,
    description,
    commitSha,
    sourcePatch,
    projectFiles,
    ignoreSecretWarnings,
    activateAt,
  } = parsed.data;

  const scheduledActivationAt = activateAt && new Date(activateAt) > new Date() ? new Date(activateAt) : null;

  if (!isValidRange(targetAppVersion)) {
    return c.json({ error: `Invalid semver range: ${targetAppVersion}` }, 400);
  }

  const newBundle = Buffer.from(await bundleFile.arrayBuffer());
  const bundleHash = sha256Hex(newBundle);

  // Scan before anything is persisted — a rejected deploy should leave no trace in storage. Real
  // value here, not theoretical: an OTA release ships straight to every device on the rollout the
  // moment it's live, with none of the code-review gate a normal PR merge already has.
  const secretFindings = scanForSecrets(newBundle.toString("utf-8"));
  if (hasBlockingFindings(secretFindings) && !ignoreSecretWarnings) {
    return c.json(
      {
        error: "Possible secrets found in this bundle — deploy blocked. Review the findings below, or retry with --allow-secrets once you've confirmed they're safe to ship.",
        findings: secretFindings,
      },
      422,
    );
  }

  const previousRelease = await bundlingDb.query.releases.findFirst({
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

  // The whole project snapshot, if the CLI captured one — stored the same way the bundle is
  // (deterministic key, not a DB column) since `GET /releases/:id/project-files` can always just
  // reconstruct the key rather than needing a stored URL. A storage hiccup here must never fail
  // the deploy itself; "Project Files" just won't be available for this one release.
  if (projectFiles) {
    try {
      await storage.upload(
        projectFilesStorageKey(owned.app.id, owned.channel.id, nextLabel),
        Buffer.from(projectFiles, "utf-8"),
        "application/json",
      );
    } catch {
      // Swallowed — see comment above.
    }
  }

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

  // Two independent gates that can each delay a release going live, checked in this order:
  // approval (a safety review, if the channel requires it) beats scheduling (a timing choice) —
  // approving a scheduled-but-ungated release moves it to "scheduled", not straight to "active"
  // (see the `approve` route below). Either way the rollout percentage requested above is
  // preserved as-is; it just can't take effect — and won't be served to any device, since
  // deviceApi.ts only ever considers status "active" — until whichever gate applies clears.
  const initialStatus = owned.channel.requireApproval ? "pending_approval" : scheduledActivationAt ? "scheduled" : "active";

  const release = await insertReturning<ReleaseRow>(releases, {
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
    status: initialStatus,
    scheduledActivationAt,
    description: description ?? null,
    commitSha: commitSha ?? null,
    sourcePatch: sourcePatch ?? null,
    secretScanFindings: secretFindings.length > 0 ? secretFindings : null,
    createdByUserId: session?.userId ?? null,
    ciKeyName: ciKeyName ?? null,
    promotedAt: initialStatus === "active" && rolloutPercentage > 0 ? new Date() : null,
  });

  await recordAuditEvent({
    orgId: c.get("orgId"),
    appId: owned.app.id,
    actorUserId: session?.userId ?? null,
    action: "release.create",
    targetType: "release",
    targetId: release.id,
    metadata: {
      label: release.label,
      channelName: owned.channel.name,
      status: release.status,
      ...(ciKeyName ? { deployedVia: "ci", ciKeyName } : {}),
    },
  });

  // Best-effort — mirrors this repo's own "never load-bearing" posture for webhook/enrichment
  // side effects (notifyRollback, fetchCommit). Posts a real commit status to GitHub so a
  // CI/CD-triggered deploy shows up right where the engineer who merged the change actually looks
  // — the commit/PR — not just in Beacon's own dashboard. Needs all three: a captured commit, the
  // app linked to a repo, and the org's GitHub connection still valid.
  if (commitSha && owned.app.githubOwner && owned.app.githubRepo) {
    postDeployStatusToGitHub(c.get("orgId"), owned.app.githubOwner, owned.app.githubRepo, commitSha, {
      id: release.id,
      label: release.label,
      appId: owned.app.id,
      channelId: owned.channel.id,
      channelName: owned.channel.name,
    }).catch(() => {});
  }

  return c.json({ release }, 201);
});

/** See the doc comment at its call site above — always best-effort, never awaited for its result
 *  to matter to the deploy response. A separate function (not inlined) so the `.catch(() => {})`
 *  at the call site can't accidentally swallow an error from code that was never actually part of
 *  the GitHub call. */
async function postDeployStatusToGitHub(
  orgId: string,
  owner: string,
  repo: string,
  commitSha: string,
  release: { id: string; label: number; appId: string; channelId: string; channelName: string },
): Promise<void> {
  const cred = await systemDb.query.credentials.findFirst({
    where: (t, { and: andFn, eq: eqFn }) => andFn(eqFn(t.orgId, orgId), eqFn(t.kind, "github")),
  });
  if (!cred) return;
  const token = decryptSecret(cred.encryptedPayload);
  await postCommitStatus(token, owner, repo, commitSha, {
    state: "success",
    description: `Beacon: deployed release #${release.label} to ${release.channelName}`,
    targetUrl: `${env.BEACON_DASHBOARD_URL.replace(/\/$/, "")}/apps/${release.appId}/channels/${release.channelId}/releases/${release.id}`,
  });
}

releaseRoutes.get("/releases/:releaseId", async (c) => {
  const owned = await loadOwnedRelease(c.req.param("releaseId"), c.get("orgId"));
  if (!owned) return c.json({ error: "Not found" }, 404);

  return c.json({ release: await attachAuthorName(owned.release, c.get("session").userId) });
});

const UpdateReleaseSchema = z.object({
  rolloutPercentage: z.number().int().min(0).max(100).optional(),
  status: z.enum(["active", "paused", "rolled_back", "disabled"]).optional(),
  description: z.string().optional(),
});

releaseRoutes.patch("/releases/:releaseId", zValidator("json", UpdateReleaseSchema), async (c) => {
  const owned = await loadOwnedRelease(c.req.param("releaseId"), c.get("orgId"));
  if (!owned) return c.json({ error: "Not found" }, 404);

  // Closes an approval-gate bypass: without this, a release's own creator could PATCH
  // `status: "active"` directly and skip the self-approval guard entirely. A release awaiting
  // approval can only leave that state through the dedicated (guarded) approve/reject endpoints.
  if (owned.release.status === "pending_approval") {
    return c.json({ error: "This release is awaiting approval — use POST /releases/:id/approve or /reject instead" }, 400);
  }

  const patch = c.req.valid("json");
  // A manual rollout-percentage change or a status other than "active" means the operator is
  // overriding whatever a scheduled ramp was doing for this release — cancel it outright rather
  // than let the next scheduler tick silently overwrite the manual change (or keep climbing a
  // release that was just paused or rolled back). See rolloutRampScheduler.ts's doc comment.
  const cancelsRamp = patch.rolloutPercentage !== undefined || (patch.status !== undefined && patch.status !== "active");
  // A future scheduledActivationAt is superseded by ANY manual status/rollout change, including
  // an explicit "go active now" — that's the whole point of overriding it manually. See
  // scheduledReleaseScheduler.ts's doc comment.
  const cancelsSchedule = patch.rolloutPercentage !== undefined || patch.status !== undefined;

  const updated = await updateReturning<ReleaseRow>(
    releases,
    {
      ...patch,
      ...(cancelsRamp ? CLEARED_RAMP_FIELDS : {}),
      ...(cancelsSchedule ? { scheduledActivationAt: null } : {}),
      promotedAt: patch.rolloutPercentage && patch.rolloutPercentage > 0 ? new Date() : owned.release.promotedAt,
    },
    eq(releases.id, owned.release.id),
  );

  return c.json({ release: updated });
});

type ReleaseRow = typeof releases.$inferSelect;

const PromoteReleaseSchema = z.object({
  targetChannelId: z.string().uuid(),
  rolloutPercentage: z.number().int().min(0).max(100).optional(),
});

releaseRoutes.post("/releases/:releaseId/promote", zValidator("json", PromoteReleaseSchema), async (c) => {
  const owned = await loadOwnedRelease(c.req.param("releaseId"), c.get("orgId"));
  if (!owned) return c.json({ error: "Not found" }, 404);

  const { targetChannelId, rolloutPercentage } = c.req.valid("json");
  const targetChannel = await bundlingDb.query.channels.findFirst({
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

  let promoted: ReleaseRow;
  try {
    promoted = await copyReleaseIntoChannel(owned.app.id, owned.release, targetChannelId, {
      rolloutPercentage: rolloutPercentage ?? 0,
      createdByUserId: c.get("session").userId,
      status: targetChannel.requireApproval ? "pending_approval" : "active",
    });
  } catch {
    return c.json({ error: "Source release's bundle is no longer available in storage" }, 409);
  }

  await recordAuditEvent({
    orgId: c.get("orgId"),
    appId: owned.app.id,
    actorUserId: c.get("session").userId,
    action: "release.promote",
    targetType: "release",
    targetId: promoted.id,
    metadata: {
      fromLabel: owned.release.label,
      fromChannelName: owned.channel.name,
      toLabel: promoted.label,
      toChannelName: targetChannel.name,
    },
  });

  return c.json({ release: promoted }, 201);
});

releaseRoutes.post("/releases/:releaseId/rollback", async (c) => {
  const owned = await loadOwnedRelease(c.req.param("releaseId"), c.get("orgId"));
  if (!owned) return c.json({ error: "Not found" }, 404);

  const updated = await updateReturning<ReleaseRow>(
    releases,
    { status: "rolled_back", rolloutPercentage: 0, scheduledActivationAt: null, ...CLEARED_RAMP_FIELDS },
    eq(releases.id, owned.release.id),
  );

  await bundlingDb.insert(deploymentEvents).values({
    releaseId: owned.release.id,
    deviceId: "__server__",
    eventType: "rollback_manual",
    metadata: {},
  });

  // Self-healing: see autoHealRollback's doc comment for why this matters — without it, devices
  // that already applied the rolled-back release would be stuck on it until someone manually
  // pushes a fresh release. `recoveryRelease` is null when there's nothing to recover to (this was
  // the channel's first release) or the last-good bundle is gone from storage — either way the
  // rollback itself above already succeeded, so this never turns success into a failure response.
  const recoveryRelease = await autoHealRollback(owned.app.id, owned.channel.id, owned.release, c.get("session").userId);

  await notifyRollback(owned.app.webhookUrl, {
    event: "rollback_manual",
    app: { id: owned.app.id, slug: owned.app.slug, name: owned.app.name },
    release: { id: owned.release.id, label: owned.release.label, channelId: owned.channel.id },
    recoveryRelease: recoveryRelease ? { id: recoveryRelease.id, label: recoveryRelease.label } : null,
    occurredAt: new Date().toISOString(),
  });

  await recordAuditEvent({
    orgId: c.get("orgId"),
    appId: owned.app.id,
    actorUserId: c.get("session").userId,
    action: "release.rollback_manual",
    targetType: "release",
    targetId: owned.release.id,
    metadata: {
      label: owned.release.label,
      channelName: owned.channel.name,
      recoveryLabel: recoveryRelease?.label ?? null,
    },
  });

  return c.json({ release: updated, recoveryRelease });
});

// Approval gate (channels.requireApproval) — a release created (or promoted) into a gated channel
// starts as "pending_approval" and is invisible to every device (deviceApi.ts only ever considers
// "active") until this fires. The self-approval guard below is the entire point of the feature:
// without it, "requires approval" would mean nothing more than an extra click by the same person.
releaseRoutes.post("/releases/:releaseId/approve", async (c) => {
  const owned = await loadOwnedRelease(c.req.param("releaseId"), c.get("orgId"));
  if (!owned) return c.json({ error: "Not found" }, 404);

  if (owned.release.status !== "pending_approval") {
    return c.json({ error: "This release isn't awaiting approval" }, 400);
  }
  if (owned.release.createdByUserId === c.get("session").userId) {
    return c.json({ error: "You can't approve your own release — ask a teammate to review it" }, 403);
  }

  // Approval clears the "pending_approval" gate, but a still-future scheduledActivationAt means
  // the release isn't meant to go live yet either — it moves to "scheduled" instead of "active",
  // and scheduledReleaseScheduler.ts's tick takes it the rest of the way once that time arrives.
  const stillScheduled = owned.release.scheduledActivationAt != null && owned.release.scheduledActivationAt > new Date();
  const nextStatus = stillScheduled ? "scheduled" : "active";

  const updated = await updateReturning<ReleaseRow>(
    releases,
    {
      status: nextStatus,
      approvedByUserId: c.get("session").userId,
      approvedAt: new Date(),
      promotedAt: nextStatus === "active" && owned.release.rolloutPercentage > 0 ? new Date() : owned.release.promotedAt,
    },
    eq(releases.id, owned.release.id),
  );

  await recordAuditEvent({
    orgId: c.get("orgId"),
    appId: owned.app.id,
    actorUserId: c.get("session").userId,
    action: "release.approve",
    targetType: "release",
    targetId: owned.release.id,
    metadata: { label: owned.release.label, channelName: owned.channel.name, resultingStatus: nextStatus },
  });

  return c.json({ release: updated });
});

// Rejecting a pending release just parks it as "disabled" — it never went live, so there's
// nothing to roll back or self-heal from (autoHealRollback's whole reason for existing).
releaseRoutes.post("/releases/:releaseId/reject", async (c) => {
  const owned = await loadOwnedRelease(c.req.param("releaseId"), c.get("orgId"));
  if (!owned) return c.json({ error: "Not found" }, 404);

  if (owned.release.status !== "pending_approval") {
    return c.json({ error: "This release isn't awaiting approval" }, 400);
  }
  if (owned.release.createdByUserId === c.get("session").userId) {
    return c.json({ error: "You can't reject your own release — ask a teammate to review it" }, 403);
  }

  const updated = await updateReturning<ReleaseRow>(
    releases,
    { status: "disabled", rolloutPercentage: 0 },
    eq(releases.id, owned.release.id),
  );

  await recordAuditEvent({
    orgId: c.get("orgId"),
    appId: owned.app.id,
    actorUserId: c.get("session").userId,
    action: "release.reject",
    targetType: "release",
    targetId: owned.release.id,
    metadata: { label: owned.release.label, channelName: owned.channel.name },
  });

  return c.json({ release: updated });
});

releaseRoutes.get("/releases/:releaseId/analytics", async (c) => {
  const owned = await loadOwnedRelease(c.req.param("releaseId"), c.get("orgId"));
  if (!owned) return c.json({ error: "Not found" }, 404);

  const eventCounts = await bundlingDb
    .select({ eventType: deploymentEvents.eventType, count: sql<number>`count(*)::int` })
    .from(deploymentEvents)
    .where(eq(deploymentEvents.releaseId, owned.release.id))
    .groupBy(deploymentEvents.eventType);

  const adoptionByDay = await bundlingDb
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

// ---------------------------------------------------------------------------
// Human-readable bundle diff — "what exactly did we change" between this release and the one it
// shipped after, as an actual text diff of the bundle content, not the compressed binary patch
// `diffUrl` already stores for devices to apply. See packages/server/src/lib/bundleDiff.ts for
// the full rationale (word-level diffing, why a small trusted dep instead of hand-rolling one,
// and the honest limitation around minified output amplifying apparent diff size).
// ---------------------------------------------------------------------------

// `?compareTo=<releaseId>` lets the caller diff against ANY other release of the same app (any
// channel — e.g. comparing a staging release against what's live in production), not just the
// one `findComparisonRelease` would auto-pick. This works for the bundle diff (unlike the source
// diff below) because `computeBundleDiff` downloads both bundles fresh from storage and diffs
// them on demand — there's nothing precomputed to be tied to a specific pair of releases.
releaseRoutes.get("/releases/:releaseId/diff", async (c) => {
  const owned = await loadOwnedRelease(c.req.param("releaseId"), c.get("orgId"));
  if (!owned) return c.json({ error: "Not found" }, 404);

  const compareToId = c.req.query("compareTo");
  let comparedTo: NonNullable<Awaited<ReturnType<typeof findComparisonRelease>>>;
  if (compareToId) {
    const compareToOwned = await loadOwnedRelease(compareToId, c.get("orgId"));
    if (!compareToOwned) return c.json({ error: "compareTo release not found" }, 404);
    if (compareToOwned.app.id !== owned.app.id) {
      return c.json({ error: "compareTo must be a release of the same app" }, 400);
    }
    comparedTo = compareToOwned.release;
  } else {
    const auto = await findComparisonRelease(owned.release);
    if (!auto) {
      return c.json({
        releaseId: owned.release.id,
        comparedToReleaseId: null,
        comparedToLabel: null,
        available: false,
        reason: "This is the first release in this channel — nothing to compare against.",
      });
    }
    comparedTo = auto;
  }

  const result = await computeBundleDiff(owned.app.id, owned.release, comparedTo);
  return c.json({
    releaseId: owned.release.id,
    comparedToReleaseId: comparedTo.id,
    comparedToLabel: comparedTo.label,
    ...result,
  });
});

// Real React Native source (App.tsx, components/*.tsx, ...), not the bundle — see
// packages/server/src/lib/sourceDiff.ts for exactly what this is, how `beacon deploy` captures
// it, and why it's not a live call to a hosted git provider's API. `comparedToLabel` here is
// purely for the dashboard's "compared to release #N" label — the diff *content* comes entirely
// from this release's own stored `sourcePatch`, captured once at deploy time, independent of
// whatever `findComparisonRelease` would otherwise pick for the bundle diff above.
releaseRoutes.get("/releases/:releaseId/source-diff", async (c) => {
  const owned = await loadOwnedRelease(c.req.param("releaseId"), c.get("orgId"));
  if (!owned) return c.json({ error: "Not found" }, 404);

  const comparedTo = await findComparisonRelease(owned.release);
  const result = computeSourceDiff(owned.release);
  return c.json({
    releaseId: owned.release.id,
    comparedToLabel: comparedTo?.label ?? null,
    ...result,
  });
});

// The whole project at this release's commit, browsable — GitHub's "Code" tab, not its diff view.
// Genuinely different from "Source" above: that shows what changed; this shows everything,
// changed or not. Same capture mechanism (a real local git read at deploy time, no hosted git
// provider API — see deploy.ts's computeProjectFilesSnapshot), same storage convention as the
// bundle itself (a deterministic key, not a DB column, so nothing needs to migrate to add this).
interface StoredProjectFile {
  path: string;
  size: number;
  binary: boolean;
  content: string | null;
}

function projectFilesStorageKey(appId: string, channelId: string, label: number): string {
  return `${appId}/${channelId}/${label}/project-files.json`;
}

async function loadProjectFilesSnapshot(appId: string, channelId: string, label: number): Promise<StoredProjectFile[] | null> {
  try {
    const buf = await storage.download(projectFilesStorageKey(appId, channelId, label));
    return JSON.parse(buf.toString("utf-8")) as StoredProjectFile[];
  } catch {
    return null;
  }
}

releaseRoutes.get("/releases/:releaseId/project-files", async (c) => {
  const owned = await loadOwnedRelease(c.req.param("releaseId"), c.get("orgId"));
  if (!owned) return c.json({ error: "Not found" }, 404);

  if (!owned.release.commitSha) {
    return c.json({
      available: false,
      reason:
        "This release wasn't deployed from a git checkout with a known commit — `beacon deploy` " +
        "captures this automatically when run inside a git repository.",
    });
  }

  const files = await loadProjectFilesSnapshot(owned.app.id, owned.channel.id, owned.release.label);
  if (!files) {
    return c.json({
      available: false,
      reason:
        "No project snapshot was captured for this release — this can happen if the checkout was " +
        "too large to attach (over 3 MB of tracked text), or if this release predates this feature.",
    });
  }

  // Content is intentionally omitted here — the tree can be sizeable, and most of it won't be
  // looked at. GET .../project-files/content?path=... fetches one file's content on demand.
  return c.json({
    available: true,
    commitSha: owned.release.commitSha,
    files: files.map(({ path, size, binary }) => ({ path, size, binary })),
  });
});

releaseRoutes.get("/releases/:releaseId/project-files/content", async (c) => {
  const owned = await loadOwnedRelease(c.req.param("releaseId"), c.get("orgId"));
  if (!owned) return c.json({ error: "Not found" }, 404);

  const path = c.req.query("path");
  if (!path) return c.json({ error: "Missing ?path=" }, 400);

  const files = await loadProjectFilesSnapshot(owned.app.id, owned.channel.id, owned.release.label);
  if (!files) return c.json({ error: "No project snapshot available for this release" }, 404);

  const file = files.find((f) => f.path === path);
  if (!file) return c.json({ error: "File not found in this release's snapshot" }, 404);
  if (file.binary || file.content === null) {
    return c.json({ error: "This file is binary — no text content to show" }, 400);
  }

  return c.json({ path: file.path, size: file.size, content: file.content });
});

// ---------------------------------------------------------------------------
// Scheduled rollout ramp — climb rolloutPercentage from its current value to a target over a
// fixed duration automatically, instead of an operator manually coming back to bump it at
// 10% -> 50% -> 100%. See @beacon/core's rolloutRamp.ts for the pure math and
// packages/server/src/lib/rolloutRampScheduler.ts for the background tick that actually applies it.
// ---------------------------------------------------------------------------

const StartRampSchema = z.object({
  targetPercentage: z.number().int().min(0).max(100),
  durationMs: z.number().int().positive(),
});

releaseRoutes.post("/releases/:releaseId/ramp", zValidator("json", StartRampSchema), async (c) => {
  const owned = await loadOwnedRelease(c.req.param("releaseId"), c.get("orgId"));
  if (!owned) return c.json({ error: "Not found" }, 404);

  const { targetPercentage, durationMs } = c.req.valid("json");
  const updated = await updateReturning<ReleaseRow>(
    releases,
    {
      rampFromPercentage: owned.release.rolloutPercentage,
      rampToPercentage: targetPercentage,
      rampDurationMs: durationMs,
      rampStartedAt: new Date(),
    },
    eq(releases.id, owned.release.id),
  );

  return c.json({ release: updated });
});

releaseRoutes.delete("/releases/:releaseId/ramp", async (c) => {
  const owned = await loadOwnedRelease(c.req.param("releaseId"), c.get("orgId"));
  if (!owned) return c.json({ error: "Not found" }, 404);

  // Cancels the ramp in place — rolloutPercentage stays at whatever it last ticked to, it just
  // stops climbing further. Not a revert to rampFromPercentage; an operator who wants a specific
  // value after cancelling can still PATCH rolloutPercentage directly.
  const updated = await updateReturning<ReleaseRow>(
    releases,
    { rampFromPercentage: null, rampToPercentage: null, rampDurationMs: null, rampStartedAt: null },
    eq(releases.id, owned.release.id),
  );

  return c.json({ release: updated });
});

// ---------------------------------------------------------------------------
// Canary/QA device allowlist — completes the `rollout_rules` table
// (packages/db/src/schema.ts), which declared "allowlist" as a rule type from the start but had
// no read or write path anywhere until now. Lets an operator ship a release to specific test
// devices — by real device id, the same one `checkForUpdate()` sends — genuinely hidden from
// everyone else, including at `rolloutPercentage: 0`, before opening it up via percentage at all.
// See @beacon/core's `isReleaseAvailableToDevice` for exactly how this composes with percentage
// rollout, and `packages/server/src/lib/rolloutRules.ts` for the storage layer.
// ---------------------------------------------------------------------------

releaseRoutes.get("/releases/:releaseId/allowlist", async (c) => {
  const owned = await loadOwnedRelease(c.req.param("releaseId"), c.get("orgId"));
  if (!owned) return c.json({ error: "Not found" }, 404);

  const deviceIds = await getAllowlistedDeviceIds(owned.release.id);
  return c.json({ deviceIds });
});

const AllowlistDevicesSchema = z.object({ deviceIds: z.array(z.string().min(1)).min(1) });

releaseRoutes.post("/releases/:releaseId/allowlist", zValidator("json", AllowlistDevicesSchema), async (c) => {
  const owned = await loadOwnedRelease(c.req.param("releaseId"), c.get("orgId"));
  if (!owned) return c.json({ error: "Not found" }, 404);

  const deviceIds = await addToAllowlist(owned.release.id, c.req.valid("json").deviceIds);
  return c.json({ deviceIds }, 201);
});

releaseRoutes.delete("/releases/:releaseId/allowlist/:deviceId", async (c) => {
  const owned = await loadOwnedRelease(c.req.param("releaseId"), c.get("orgId"));
  if (!owned) return c.json({ error: "Not found" }, 404);

  const deviceIds = await removeFromAllowlist(owned.release.id, c.req.param("deviceId"));
  return c.json({ deviceIds });
});
