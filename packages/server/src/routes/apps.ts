import { Hono } from "hono";
import { z } from "zod";
import { zValidator } from "@hono/zod-validator";
import {
  and,
  bundlingDb,
  apps,
  channels,
  appMembers,
  deleteAndCheck,
  eq,
  insertReturning,
  updateReturning,
  upsertReturning,
  systemDb,
  apiKeys as apiKeysTable,
  systemInsertReturning,
  systemUpdateReturning,
} from "@beacon/db";
import { generateSigningKeyPair } from "@beacon/core";
import { PlatformEnum } from "@beacon/shared";
import { encryptPrivateKey } from "../lib/masterKey.js";
import { generateApiKey } from "../auth.js";
import { listAuditLog, recordAuditEvent } from "../lib/auditLog.js";

// Auth: requireSession is applied in index.ts against this router's concrete mount patterns
// ("/apps", "/apps/*") directly on the top-level app — see index.ts's comment for why a `"*"`
// registered on this router (or on any wrapper app) mounted at a root-ish prefix isn't safely
// scoped by Hono and leaked into sibling routers instead.
export const appsRoutes = new Hono();

type AppRow = typeof apps.$inferSelect;
type ChannelRow = typeof channels.$inferSelect;
type ApiKeyRow = typeof apiKeysTable.$inferSelect;
type AppMemberRow = typeof appMembers.$inferSelect;

appsRoutes.get("/", async (c) => {
  const orgId = c.get("orgId");
  const rows = await bundlingDb.query.apps.findMany({ where: (t, { eq: eqFn }) => eqFn(t.orgId, orgId) });
  // FIX: this previously returned raw rows, including `signingPrivateKeyEncrypted` — an
  // org member's browser had no reason to ever receive that blob. GET /:appId and POST / already
  // stripped it; this list endpoint just hadn't been kept in sync. Found via a real API
  // inspection while wiring up an end-to-end demo, not a synthetic review.
  const safeApps = rows.map(({ signingPrivateKeyEncrypted: _omit, ...safeApp }) => safeApp);
  return c.json({ apps: safeApps });
});

const CreateAppSchema = z.object({
  name: z.string().min(1),
  slug: z
    .string()
    .min(1)
    .regex(/^[a-z0-9-]+$/, "slug must be lowercase letters, numbers, and hyphens"),
  platform: PlatformEnum,
  bundleId: z.string().min(1),
});

appsRoutes.post("/", zValidator("json", CreateAppSchema), async (c) => {
  const orgId = c.get("orgId");
  const body = c.req.valid("json");

  const existing = await bundlingDb.query.apps.findFirst({
    where: (t, { eq: eqFn, and: andFn }) => andFn(eqFn(t.orgId, orgId), eqFn(t.slug, body.slug)),
  });
  if (existing) return c.json({ error: "An app with that slug already exists" }, 409);

  // Every app gets its own Ed25519 signing keypair at creation time; the public key ships
  // inside the RN SDK config and every bundle/patch is verified against it before applying.
  const { publicKey, privateKey } = generateSigningKeyPair();

  const app = await insertReturning<AppRow>(apps, {
    orgId,
    name: body.name,
    slug: body.slug,
    platform: body.platform,
    bundleId: body.bundleId,
    signingPublicKey: publicKey,
    signingPrivateKeyEncrypted: encryptPrivateKey(privateKey),
  });

  // Seed the two channels every app starts with.
  await bundlingDb.insert(channels).values([
    { appId: app.id, name: "production" },
    { appId: app.id, name: "staging" },
  ]);

  const { signingPrivateKeyEncrypted: _omit, ...safeApp } = app;
  return c.json({ app: safeApp }, 201);
});

appsRoutes.get("/:appId", async (c) => {
  const orgId = c.get("orgId");
  const app = await bundlingDb.query.apps.findFirst({
    where: (t, { eq: eqFn, and: andFn }) => andFn(eqFn(t.id, c.req.param("appId")), eqFn(t.orgId, orgId)),
  });
  if (!app) return c.json({ error: "Not found" }, 404);
  const { signingPrivateKeyEncrypted: _omit, ...safeApp } = app;
  return c.json({ app: safeApp });
});

appsRoutes.delete("/:appId", async (c) => {
  const orgId = c.get("orgId");
  const deleted = await deleteAndCheck(apps, and(eq(apps.id, c.req.param("appId")), eq(apps.orgId, orgId)));
  if (!deleted) return c.json({ error: "Not found" }, 404);
  return c.json({ deleted: true });
});

// ---------------------------------------------------------------------------
// Per-app auto-rollback config + webhook — both were previously either a single hardcoded global
// (crash-rate threshold: AUTO_ROLLBACK_DEFAULTS in packages/shared/src/types.ts, never overridden
// anywhere) or nonexistent (no notification of any kind fired on rollback). Null fields here mean
// "use the default"/"no webhook configured", not zero/disabled — see deviceApi.ts's crash_detected
// handler and releaseRecovery.ts's rollback callers for how these are actually consumed.
// ---------------------------------------------------------------------------

const AutoRollbackConfigSchema = z.object({
  minSampleSize: z.number().int().positive().nullable().optional(),
  crashRateThreshold: z.number().min(0).max(1).nullable().optional(),
  observationWindowMs: z.number().int().positive().nullable().optional(),
  webhookUrl: z.string().url().nullable().optional(),
});

appsRoutes.patch("/:appId/auto-rollback-config", zValidator("json", AutoRollbackConfigSchema), async (c) => {
  const orgId = c.get("orgId");
  const body = c.req.valid("json");

  const updated = await updateReturning<AppRow>(
    apps,
    {
      ...(body.minSampleSize !== undefined ? { autoRollbackMinSampleSize: body.minSampleSize } : {}),
      ...(body.crashRateThreshold !== undefined ? { autoRollbackCrashRateThreshold: body.crashRateThreshold } : {}),
      ...(body.observationWindowMs !== undefined ? { autoRollbackObservationWindowMs: body.observationWindowMs } : {}),
      ...(body.webhookUrl !== undefined ? { webhookUrl: body.webhookUrl } : {}),
    },
    and(eq(apps.id, c.req.param("appId")), eq(apps.orgId, orgId)),
  );

  if (!updated) return c.json({ error: "Not found" }, 404);

  await recordAuditEvent({
    orgId,
    appId: updated.id,
    actorUserId: c.get("session").userId,
    action: "app.auto_rollback_config_changed",
    targetType: "app",
    targetId: updated.id,
    metadata: {
      minSampleSize: updated.autoRollbackMinSampleSize,
      crashRateThreshold: updated.autoRollbackCrashRateThreshold,
      observationWindowMs: updated.autoRollbackObservationWindowMs,
      webhookUrlSet: updated.webhookUrl != null,
    },
  });

  const { signingPrivateKeyEncrypted: _omit, ...safeApp } = updated;
  return c.json({ app: safeApp });
});

// ---------------------------------------------------------------------------
// Channels
// ---------------------------------------------------------------------------

appsRoutes.get("/:appId/channels", async (c) => {
  const rows = await bundlingDb.query.channels.findMany({
    where: (t, { eq: eqFn }) => eqFn(t.appId, c.req.param("appId")),
    orderBy: (t, { asc }) => asc(t.name),
  });
  return c.json({ channels: rows });
});

const CreateChannelSchema = z.object({ name: z.string().min(1).regex(/^[a-z0-9-]+$/) });

appsRoutes.post("/:appId/channels", zValidator("json", CreateChannelSchema), async (c) => {
  const channel = await insertReturning<ChannelRow>(channels, { appId: c.req.param("appId"), name: c.req.valid("json").name });
  return c.json({ channel }, 201);
});

const UpdateChannelSchema = z.object({ requireApproval: z.boolean() });

// Gates every future release created in this channel behind a second teammate's approval — see
// releaseStatusEnum's "pending_approval" comment in packages/db/src/schema/bundling/postgres.ts.
// Doesn't touch releases that already exist; only affects what happens the next time someone
// deploys here.
appsRoutes.patch("/:appId/channels/:channelId", zValidator("json", UpdateChannelSchema), async (c) => {
  const updated = await updateReturning<ChannelRow>(
    channels,
    { requireApproval: c.req.valid("json").requireApproval },
    and(eq(channels.id, c.req.param("channelId")), eq(channels.appId, c.req.param("appId"))),
  );
  if (!updated) return c.json({ error: "Not found" }, 404);

  await recordAuditEvent({
    orgId: c.get("orgId"),
    appId: c.req.param("appId"),
    actorUserId: c.get("session").userId,
    action: "channel.require_approval_changed",
    targetType: "channel",
    targetId: updated.id,
    metadata: { channelName: updated.name, requireApproval: updated.requireApproval },
  });

  return c.json({ channel: updated });
});

// ---------------------------------------------------------------------------
// Devices (read-only — populated by the device-facing API)
// ---------------------------------------------------------------------------

appsRoutes.get("/:appId/devices", async (c) => {
  const limit = Math.min(Number(c.req.query("limit") ?? 50), 200);
  const rows = await bundlingDb.query.devices.findMany({
    where: (t, { eq: eqFn }) => eqFn(t.appId, c.req.param("appId")),
    orderBy: (t, { desc: descFn }) => descFn(t.lastSeenAt),
    limit,
  });
  return c.json({ devices: rows });
});

// ---------------------------------------------------------------------------
// API keys (device-facing credentials, scoped to the org) — live in the **System** DB, not the
// Bundling DB, alongside everything else that's about who/what can authenticate (orgs, users, the
// credential vault) — see `packages/db/src/schema/system/postgres.ts`'s doc comment. What they
// authenticate *to* (check-for-update, report-status) is bundling data, but the key record itself
// is access-control, not release data.
// ---------------------------------------------------------------------------

appsRoutes.get("/:appId/api-keys", async (c) => {
  const orgId = c.get("orgId");
  const rows = await systemDb.query.apiKeys.findMany({
    where: (t, { eq: eqFn }) => eqFn(t.orgId, orgId),
    orderBy: (t, { desc: descFn }) => descFn(t.createdAt),
  });
  return c.json({ apiKeys: rows.map(({ keyHash: _omit, ...rest }) => rest) });
});

// "device" (default, backward compatible) — the RN SDK's check-for-update/report-status calls.
// "ci" — a pipeline's non-interactive `beacon deploy` (see auth.ts's `requireSessionOrCiKey`).
const CreateApiKeySchema = z.object({ name: z.string().min(1), scope: z.enum(["device", "ci"]).default("device") });

appsRoutes.post("/:appId/api-keys", zValidator("json", CreateApiKeySchema), async (c) => {
  const orgId = c.get("orgId");
  const { fullKey, prefix, hash } = generateApiKey();
  const { name, scope } = c.req.valid("json");

  const row = await systemInsertReturning<ApiKeyRow>(apiKeysTable, { orgId, name, scope, keyPrefix: prefix, keyHash: hash });

  // The full key is only ever returned once — the server never stores or shows it again.
  const { keyHash: _omit, ...safeRow } = row;
  return c.json({ apiKey: safeRow, key: fullKey }, 201);
});

appsRoutes.delete("/api-keys/:keyId", async (c) => {
  const orgId = c.get("orgId");
  const updated = await systemUpdateReturning<ApiKeyRow>(
    apiKeysTable,
    { revokedAt: new Date() },
    and(eq(apiKeysTable.id, c.req.param("keyId")), eq(apiKeysTable.orgId, orgId)),
  );
  if (!updated) return c.json({ error: "Not found" }, 404);
  return c.json({ revoked: true });
});

// ---------------------------------------------------------------------------
// Per-app members — additive to a user's org-wide role, not a replacement for it. Lets an org
// running multiple apps for different teams grant access to one specific app without making
// someone an org-wide admin. See `packages/db/src/schema/bundling/postgres.ts`'s `appMembers`
// comment. Every route here still gates on `orgId` first (via `loadOwnedApp` below) — app
// membership can only ever narrow an existing org member's access, never grant access across orgs.
//
// `appMembers` lives in the Bundling DB (it's per-app), but `userId` is a soft reference to a
// System DB `users.id` — the two databases can't share a real foreign key, so name/email are
// looked up with a separate System DB query and merged in application code below, rather than a
// single relational `with: { user: {...} } }` query like this used to be able to do.
// ---------------------------------------------------------------------------

async function loadOwnedApp(appId: string, orgId: string) {
  return bundlingDb.query.apps.findFirst({
    where: (t, { eq: eqFn, and: andFn }) => andFn(eqFn(t.id, appId), eqFn(t.orgId, orgId)),
  });
}

appsRoutes.get("/:appId/members", async (c) => {
  const app = await loadOwnedApp(c.req.param("appId"), c.get("orgId"));
  if (!app) return c.json({ error: "Not found" }, 404);

  const rows = await bundlingDb.query.appMembers.findMany({ where: (t, { eq: eqFn }) => eqFn(t.appId, app.id) });
  const userIds = [...new Set(rows.map((r) => r.userId))];
  const memberUsers = userIds.length
    ? await systemDb.query.users.findMany({ where: (t, { inArray }) => inArray(t.id, userIds), columns: { id: true, name: true, email: true } })
    : [];
  const userById = new Map(memberUsers.map((u) => [u.id, u]));
  const members = rows.map((m) => ({ ...m, name: userById.get(m.userId)?.name ?? null, email: userById.get(m.userId)?.email ?? null }));
  return c.json({ members });
});

const AddAppMemberSchema = z.object({
  userId: z.string().uuid(),
  role: z.enum(["owner", "admin", "member"]).default("member"),
});

appsRoutes.post("/:appId/members", zValidator("json", AddAppMemberSchema), async (c) => {
  const orgId = c.get("orgId");
  const app = await loadOwnedApp(c.req.param("appId"), orgId);
  if (!app) return c.json({ error: "Not found" }, 404);

  const { userId, role } = c.req.valid("json");
  // Must already be a member of the SAME org — this endpoint narrows an existing org member's
  // access to one app, it is not a way to invite someone who has never signed up at all (that's
  // `POST /orgs/me/members`, which actually creates the account). System DB lookup — see file doc
  // comment above.
  const targetUser = await systemDb.query.users.findFirst({
    where: (t, { eq: eqFn, and: andFn }) => andFn(eqFn(t.id, userId), eqFn(t.orgId, orgId)),
  });
  if (!targetUser) return c.json({ error: "No such user in this organization" }, 404);

  const member = await upsertReturning<AppMemberRow>(
    appMembers,
    () =>
      bundlingDb.query.appMembers.findFirst({
        where: (t, { and: andFn, eq: eqFn }) => andFn(eqFn(t.appId, app.id), eqFn(t.userId, userId)),
      }),
    { appId: app.id, userId, role },
    { role },
  );

  return c.json({ member: { ...member, name: targetUser.name, email: targetUser.email } }, 201);
});

appsRoutes.delete("/:appId/members/:userId", async (c) => {
  const app = await loadOwnedApp(c.req.param("appId"), c.get("orgId"));
  if (!app) return c.json({ error: "Not found" }, 404);

  const removed = await deleteAndCheck(appMembers, and(eq(appMembers.appId, app.id), eq(appMembers.userId, c.req.param("userId"))));
  if (!removed) return c.json({ error: "Not found" }, 404);
  return c.json({ removed: true });
});

// ---------------------------------------------------------------------------
// Audit log — "who did what, when". See packages/server/src/lib/auditLog.ts for exactly which
// actions get recorded and why it's deliberately not a catch-all activity feed.
// ---------------------------------------------------------------------------

appsRoutes.get("/:appId/audit-log", async (c) => {
  const app = await loadOwnedApp(c.req.param("appId"), c.get("orgId"));
  if (!app) return c.json({ error: "Not found" }, 404);

  const entries = await listAuditLog(app.id, Math.min(Number(c.req.query("limit") ?? 100), 500));
  return c.json({ entries });
});
