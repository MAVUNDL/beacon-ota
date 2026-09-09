import { Hono } from "hono";
import { z } from "zod";
import { zValidator } from "@hono/zod-validator";
import { and, apps, bundlingDb, credentials, eq, systemDb, systemDeleteAndCheck, systemInsertReturning, updateReturning } from "@beacon/db";
import { signOAuthState, verifyOAuthState } from "../auth.js";
import { decryptSecret, encryptSecret } from "../lib/masterKey.js";
import { buildAuthorizeUrl, exchangeCodeForToken, fetchCommit, isGitHubConfigured, listAccessibleRepos, testGitHubToken } from "../lib/github.js";

/**
 * The GitHub OAuth App integration: connect once per org (Settings > Integrations > GitHub), link
 * a repo per app, and every release with a `commitSha` (already captured locally by `beacon
 * deploy` — see `sourceDiff.ts`) can show real commit detail fetched live from GitHub. Only one
 * connected GitHub account per org at a time — reconnecting replaces it, the same "Connect with
 * GitHub" UX every OAuth-based integration uses, unlike the database credential vault, which
 * deliberately keeps several candidates around at once.
 */
export const integrationsRoutes = new Hono();

async function findGitHubCredential(orgId: string) {
  return systemDb.query.credentials.findFirst({
    where: (t, { and: andFn, eq: eqFn }) => andFn(eqFn(t.orgId, orgId), eqFn(t.kind, "github")),
  });
}

integrationsRoutes.get("/integrations/github/status", async (c) => {
  const configured = isGitHubConfigured();
  if (!configured) return c.json({ configured, connected: false, login: null });

  const row = await findGitHubCredential(c.get("orgId"));
  return c.json({ configured, connected: Boolean(row), login: row?.name.replace(/^GitHub — /, "") ?? null });
});

integrationsRoutes.get("/integrations/github/authorize", async (c) => {
  if (!isGitHubConfigured()) return c.json({ error: "GitHub integration is not configured on this server" }, 501);
  const session = c.get("session");
  const state = await signOAuthState({ orgId: session.orgId, userId: session.userId });
  return c.json({ url: buildAuthorizeUrl(state) });
});

const CallbackSchema = z.object({ code: z.string().min(1), state: z.string().min(1) });

integrationsRoutes.post("/integrations/github/callback", zValidator("json", CallbackSchema), async (c) => {
  if (!isGitHubConfigured()) return c.json({ error: "GitHub integration is not configured on this server" }, 501);
  const { code, state } = c.req.valid("json");
  const session = c.get("session");

  let stateClaims;
  try {
    stateClaims = await verifyOAuthState(state);
  } catch {
    return c.json({ error: "This connection attempt expired or is invalid — try connecting again" }, 400);
  }
  // Defense in depth: the state was signed for a specific org/user, so it can't be replayed
  // against a different session even if somehow intercepted mid-flow.
  if (stateClaims.orgId !== session.orgId || stateClaims.userId !== session.userId) {
    return c.json({ error: "This connection attempt doesn't match your current session — try connecting again" }, 400);
  }

  let identity;
  try {
    identity = await exchangeCodeForToken(code);
  } catch (err) {
    return c.json({ error: err instanceof Error ? err.message : "Could not complete the GitHub connection" }, 422);
  }

  // Only one GitHub connection per org — replace, don't accumulate.
  const existing = await findGitHubCredential(session.orgId);
  if (existing) await systemDeleteAndCheck(credentials, and(eq(credentials.id, existing.id), eq(credentials.orgId, session.orgId)));

  await systemInsertReturning(credentials, {
    orgId: session.orgId,
    kind: "github",
    name: `GitHub — ${identity.login}`,
    driver: null,
    encryptedPayload: encryptSecret(identity.accessToken),
    createdByUserId: session.userId,
  });

  return c.json({ connected: true, login: identity.login });
});

integrationsRoutes.delete("/integrations/github", async (c) => {
  const orgId = c.get("orgId");
  const existing = await findGitHubCredential(orgId);
  if (!existing) return c.json({ error: "Not connected" }, 404);
  await systemDeleteAndCheck(credentials, and(eq(credentials.id, existing.id), eq(credentials.orgId, orgId)));
  return c.json({ disconnected: true });
});

integrationsRoutes.get("/integrations/github/repos", async (c) => {
  const cred = await findGitHubCredential(c.get("orgId"));
  if (!cred) return c.json({ error: "GitHub is not connected for this org" }, 409);
  const token = decryptSecret(cred.encryptedPayload);
  try {
    const repos = await listAccessibleRepos(token);
    return c.json({ repos });
  } catch (err) {
    return c.json({ error: err instanceof Error ? err.message : "Could not list repositories" }, 502);
  }
});

const LinkRepoSchema = z.object({
  owner: z.string().min(1).nullable(),
  repo: z.string().min(1).nullable(),
});

// Mounted at "/apps/:appId/github" from index.ts, alongside the rest of apps.ts's routes — kept
// here rather than in apps.ts since it's entirely about the GitHub integration, not app CRUD.
integrationsRoutes.patch("/apps/:appId/github", zValidator("json", LinkRepoSchema), async (c) => {
  const orgId = c.get("orgId");
  const { owner, repo } = c.req.valid("json");

  if (owner && repo) {
    const cred = await findGitHubCredential(orgId);
    if (!cred) return c.json({ error: "GitHub is not connected for this org" }, 409);
    const token = decryptSecret(cred.encryptedPayload);
    const testResult = await testGitHubToken(token);
    if (!testResult.ok) return c.json({ error: `GitHub connection is no longer valid: ${testResult.reason}` }, 409);
  }

  const updated = await updateReturning<typeof apps.$inferSelect>(
    apps,
    { githubOwner: owner, githubRepo: repo },
    and(eq(apps.id, c.req.param("appId")), eq(apps.orgId, orgId)),
  );
  if (!updated) return c.json({ error: "Not found" }, 404);
  const { signingPrivateKeyEncrypted: _omit, ...safeApp } = updated;
  return c.json({ app: safeApp });
});

// Mounted at "/releases/:releaseId/commit" from index.ts alongside releases.ts's own routes.
integrationsRoutes.get("/releases/:releaseId/commit", async (c) => {
  const orgId = c.get("orgId");
  const release = await bundlingDb.query.releases.findFirst({ where: (t, { eq: eqFn }) => eqFn(t.id, c.req.param("releaseId")) });
  if (!release) return c.json({ error: "Not found" }, 404);
  if (!release.commitSha) return c.json({ available: false, reason: "This release has no commit associated with it." });

  const channel = await bundlingDb.query.channels.findFirst({ where: (t, { eq: eqFn }) => eqFn(t.id, release.channelId) });
  const app = channel
    ? await bundlingDb.query.apps.findFirst({ where: (t, { eq: eqFn, and: andFn }) => andFn(eqFn(t.id, channel.appId), eqFn(t.orgId, orgId)) })
    : null;
  if (!app) return c.json({ error: "Not found" }, 404);
  if (!app.githubOwner || !app.githubRepo) {
    return c.json({ available: false, reason: "This app isn't linked to a GitHub repo yet — see Settings on the app." });
  }

  const cred = await findGitHubCredential(orgId);
  if (!cred) return c.json({ available: false, reason: "GitHub isn't connected for this org anymore." });

  try {
    const commit = await fetchCommit(decryptSecret(cred.encryptedPayload), app.githubOwner, app.githubRepo, release.commitSha);
    return c.json({ available: true, commit, repoFullName: `${app.githubOwner}/${app.githubRepo}` });
  } catch (err) {
    return c.json({ available: false, reason: err instanceof Error ? err.message : "Could not fetch this commit from GitHub" });
  }
});
