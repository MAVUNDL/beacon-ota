import { Hono } from "hono";
import { z } from "zod";
import { zValidator } from "@hono/zod-validator";
import { and, eq } from "drizzle-orm";
import { db, apps, channels, apiKeys as apiKeysTable } from "@beacon/db";
import { generateSigningKeyPair } from "@beacon/core";
import { PlatformEnum } from "@beacon/shared";
import { encryptPrivateKey } from "../lib/masterKey.js";
import { generateApiKey } from "../auth.js";

// Auth: requireSession is applied in index.ts against this router's concrete mount patterns
// ("/apps", "/apps/*") directly on the top-level app — see index.ts's comment for why a `"*"`
// registered on this router (or on any wrapper app) mounted at a root-ish prefix isn't safely
// scoped by Hono and leaked into sibling routers instead.
export const appsRoutes = new Hono();

appsRoutes.get("/", async (c) => {
  const orgId = c.get("orgId");
  const rows = await db.query.apps.findMany({ where: (t, { eq: eqFn }) => eqFn(t.orgId, orgId) });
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

  const existing = await db.query.apps.findFirst({
    where: (t, { eq: eqFn, and: andFn }) => andFn(eqFn(t.orgId, orgId), eqFn(t.slug, body.slug)),
  });
  if (existing) return c.json({ error: "An app with that slug already exists" }, 409);

  // Every app gets its own Ed25519 signing keypair at creation time; the public key ships
  // inside the RN SDK config and every bundle/patch is verified against it before applying.
  const { publicKey, privateKey } = generateSigningKeyPair();

  const [app] = await db
    .insert(apps)
    .values({
      orgId,
      name: body.name,
      slug: body.slug,
      platform: body.platform,
      bundleId: body.bundleId,
      signingPublicKey: publicKey,
      signingPrivateKeyEncrypted: encryptPrivateKey(privateKey),
    })
    .returning();

  // Seed the two channels every app starts with.
  await db.insert(channels).values([
    { appId: app.id, name: "production" },
    { appId: app.id, name: "staging" },
  ]);

  const { signingPrivateKeyEncrypted: _omit, ...safeApp } = app;
  return c.json({ app: safeApp }, 201);
});

appsRoutes.get("/:appId", async (c) => {
  const orgId = c.get("orgId");
  const app = await db.query.apps.findFirst({
    where: (t, { eq: eqFn, and: andFn }) => andFn(eqFn(t.id, c.req.param("appId")), eqFn(t.orgId, orgId)),
  });
  if (!app) return c.json({ error: "Not found" }, 404);
  const { signingPrivateKeyEncrypted: _omit, ...safeApp } = app;
  return c.json({ app: safeApp });
});

appsRoutes.delete("/:appId", async (c) => {
  const orgId = c.get("orgId");
  const result = await db
    .delete(apps)
    .where(and(eq(apps.id, c.req.param("appId")), eq(apps.orgId, orgId)))
    .returning({ id: apps.id });
  if (result.length === 0) return c.json({ error: "Not found" }, 404);
  return c.json({ deleted: true });
});

// ---------------------------------------------------------------------------
// Channels
// ---------------------------------------------------------------------------

appsRoutes.get("/:appId/channels", async (c) => {
  const rows = await db.query.channels.findMany({
    where: (t, { eq: eqFn }) => eqFn(t.appId, c.req.param("appId")),
    orderBy: (t, { asc }) => asc(t.name),
  });
  return c.json({ channels: rows });
});

const CreateChannelSchema = z.object({ name: z.string().min(1).regex(/^[a-z0-9-]+$/) });

appsRoutes.post("/:appId/channels", zValidator("json", CreateChannelSchema), async (c) => {
  const [channel] = await db
    .insert(channels)
    .values({ appId: c.req.param("appId"), name: c.req.valid("json").name })
    .returning();
  return c.json({ channel }, 201);
});

// ---------------------------------------------------------------------------
// Devices (read-only — populated by the device-facing API)
// ---------------------------------------------------------------------------

appsRoutes.get("/:appId/devices", async (c) => {
  const limit = Math.min(Number(c.req.query("limit") ?? 50), 200);
  const rows = await db.query.devices.findMany({
    where: (t, { eq: eqFn }) => eqFn(t.appId, c.req.param("appId")),
    orderBy: (t, { desc: descFn }) => descFn(t.lastSeenAt),
    limit,
  });
  return c.json({ devices: rows });
});

// ---------------------------------------------------------------------------
// API keys (device-facing credentials, scoped to the org)
// ---------------------------------------------------------------------------

appsRoutes.get("/:appId/api-keys", async (c) => {
  const orgId = c.get("orgId");
  const rows = await db.query.apiKeys.findMany({
    where: (t, { eq: eqFn }) => eqFn(t.orgId, orgId),
    orderBy: (t, { desc: descFn }) => descFn(t.createdAt),
  });
  return c.json({ apiKeys: rows.map(({ keyHash: _omit, ...rest }) => rest) });
});

const CreateApiKeySchema = z.object({ name: z.string().min(1) });

appsRoutes.post("/:appId/api-keys", zValidator("json", CreateApiKeySchema), async (c) => {
  const orgId = c.get("orgId");
  const { fullKey, prefix, hash } = generateApiKey();

  const [row] = await db
    .insert(apiKeysTable)
    .values({ orgId, name: c.req.valid("json").name, keyPrefix: prefix, keyHash: hash })
    .returning();

  // The full key is only ever returned once — the server never stores or shows it again.
  const { keyHash: _omit, ...safeRow } = row;
  return c.json({ apiKey: safeRow, key: fullKey }, 201);
});

appsRoutes.delete("/api-keys/:keyId", async (c) => {
  const orgId = c.get("orgId");
  const result = await db
    .update(apiKeysTable)
    .set({ revokedAt: new Date() })
    .where(and(eq(apiKeysTable.id, c.req.param("keyId")), eq(apiKeysTable.orgId, orgId)))
    .returning({ id: apiKeysTable.id });
  if (result.length === 0) return c.json({ error: "Not found" }, 404);
  return c.json({ revoked: true });
});
