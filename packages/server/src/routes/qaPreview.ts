import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { bundlingDb, deploymentEvents, eq, qaTestSessions, systemDb, updateReturning } from "@beacon/db";
import { QaPreviewFeedbackRequestSchema, QaPreviewFetchRequestSchema, QaPreviewListRequestSchema } from "@beacon/shared";
import { addToAllowlist, getAllowlistedDeviceIds } from "../lib/rolloutRules.js";

/**
 * Device-facing half of the QA version-switcher (see `@beacon/shared`'s doc comment above the
 * `QaPreview*` schemas for the full picture). Auth is `X-Beacon-Key` — `requireApiKey`, the same
 * device-scoped key `check-for-update`/`report-status` use, applied in index.ts against this
 * router's exact concrete paths (see that file's comment on why a wildcard on a router mounted at
 * "/" isn't safely scoped by Hono).
 *
 * There is deliberately no "list every channel/release" endpoint here, or anywhere else in Beacon's
 * device-facing API — a device can only ever discover a release it has an actual `qa_test_sessions`
 * row for, created by an operator explicitly inviting that device (dashboard's Test Lab tab, or
 * `POST /releases/:id/qa-sessions`). That invitation, not the API key alone, is this router's whole
 * authorization model.
 */
export const qaPreviewRoutes = new Hono();

qaPreviewRoutes.post("/qa-preview/list", zValidator("json", QaPreviewListRequestSchema), async (c) => {
  const { appId, deviceId } = c.req.valid("json");
  const app = await bundlingDb.query.apps.findFirst({
    where: (t, { eq: eqFn, and: andFn }) => andFn(eqFn(t.id, appId), eqFn(t.orgId, c.get("orgId"))),
  });
  if (!app) return c.json({ error: "App not found" }, 404);

  const appChannels = await bundlingDb.query.channels.findMany({ where: (t, { eq: eqFn }) => eqFn(t.appId, app.id) });
  if (appChannels.length === 0) return c.json({ sessions: [] });
  const channelById = new Map(appChannels.map((ch) => [ch.id, ch.name]));

  const appReleases = await bundlingDb.query.releases.findMany({
    where: (t, { inArray }) => inArray(t.channelId, appChannels.map((ch) => ch.id)),
  });
  if (appReleases.length === 0) return c.json({ sessions: [] });
  const releaseById = new Map(appReleases.map((r) => [r.id, r]));

  const sessions = await bundlingDb.query.qaTestSessions.findMany({
    where: (t, { and: andFn, eq: eqFn, inArray }) =>
      andFn(
        eqFn(t.testerDeviceId, deviceId),
        inArray(
          t.releaseId,
          appReleases.map((r) => r.id),
        ),
      ),
    orderBy: (t, { desc }) => desc(t.createdAt),
  });

  return c.json({
    sessions: sessions.map((session) => {
      const release = releaseById.get(session.releaseId)!;
      return {
        sessionId: session.id,
        releaseId: release.id,
        channelName: channelById.get(release.channelId) ?? "?",
        label: release.label,
        description: release.description,
        isMandatory: release.isMandatory,
        status: session.status,
        feedback: session.feedback,
        createdAt: session.createdAt,
      };
    }),
  });
});

qaPreviewRoutes.post("/qa-preview/fetch", zValidator("json", QaPreviewFetchRequestSchema), async (c) => {
  const { appId, deviceId, releaseId } = c.req.valid("json");
  const app = await bundlingDb.query.apps.findFirst({
    where: (t, { eq: eqFn, and: andFn }) => andFn(eqFn(t.id, appId), eqFn(t.orgId, c.get("orgId"))),
  });
  if (!app) return c.json({ error: "App not found" }, 404);

  const release = await bundlingDb.query.releases.findFirst({ where: (t, { eq: eqFn }) => eqFn(t.id, releaseId) });
  if (!release) return c.json({ error: "Release not found" }, 404);
  const channel = await bundlingDb.query.channels.findFirst({ where: (t, { eq: eqFn }) => eqFn(t.id, release.channelId) });
  if (!channel || channel.appId !== app.id) return c.json({ error: "Release not found" }, 404);

  // The whole authorization check for this endpoint: a device may only fetch a release it has a
  // real qa_test_sessions row for. See this file's doc comment — there is no broader "list/fetch
  // any release" capability for a device to fall back on.
  const session = await bundlingDb.query.qaTestSessions.findFirst({
    where: (t, { and: andFn, eq: eqFn }) => andFn(eqFn(t.releaseId, release.id), eqFn(t.testerDeviceId, deviceId)),
  });
  if (!session) return c.json({ error: "This device has not been invited to preview this release" }, 403);

  // Defense in depth, not the primary gate above: creating a session already allowlists the device
  // (qaSessions.ts), so this should always already be true — but stays correct even if an operator
  // manually edited the allowlist without touching the session, and costs nothing extra when it's
  // already a no-op merge (see rolloutRules.ts's addToAllowlist).
  const allowlisted = await getAllowlistedDeviceIds(release.id);
  if (!allowlisted.includes(deviceId)) await addToAllowlist(release.id, [deviceId]);

  // Only `name` is looked up (never the rest of the users row) — same care as releases.ts's
  // `attachAuthorName` helper and deviceApi.ts's check-for-update handler.
  const author = release.createdByUserId
    ? await systemDb.query.users.findFirst({ where: (t, { eq: eqFn }) => eqFn(t.id, release.createdByUserId!), columns: { name: true } })
    : null;

  await bundlingDb.insert(deploymentEvents).values({
    releaseId: release.id,
    deviceId,
    eventType: "check",
    metadata: { qaPreview: true },
  });

  // Always the full bundle, never a diff — this is a one-off targeted fetch outside the device's
  // normal per-channel label progression (the tester may not even be on this release's channel at
  // all), so there's no base release guaranteed to still match what's on disk to diff against.
  return c.json({
    release: {
      id: release.id,
      label: release.label,
      downloadUrl: release.bundleUrl,
      isDiff: false,
      hash: release.bundleHash,
      signature: release.signature,
      isMandatory: release.isMandatory,
      size: release.bundleSize,
      releaseNotes: release.description,
      author: author?.name ?? null,
    },
  });
});

qaPreviewRoutes.post("/qa-preview/feedback", zValidator("json", QaPreviewFeedbackRequestSchema), async (c) => {
  const { appId, deviceId, sessionId, status, feedback } = c.req.valid("json");
  const app = await bundlingDb.query.apps.findFirst({
    where: (t, { eq: eqFn, and: andFn }) => andFn(eqFn(t.id, appId), eqFn(t.orgId, c.get("orgId"))),
  });
  if (!app) return c.json({ error: "App not found" }, 404);

  const session = await bundlingDb.query.qaTestSessions.findFirst({ where: (t, { eq: eqFn }) => eqFn(t.id, sessionId) });
  // `testerDeviceId` must match the caller's own `deviceId` — the only authorization this endpoint
  // has beyond the API key itself, and it's what stops a device from ever updating a session that
  // was never actually assigned to it, even one for a release/app it could otherwise see.
  if (!session || session.testerDeviceId !== deviceId) return c.json({ error: "Not found" }, 404);

  const release = await bundlingDb.query.releases.findFirst({ where: (t, { eq: eqFn }) => eqFn(t.id, session.releaseId) });
  const channel = release
    ? await bundlingDb.query.channels.findFirst({ where: (t, { eq: eqFn }) => eqFn(t.id, release.channelId) })
    : null;
  if (!release || !channel || channel.appId !== app.id) return c.json({ error: "Not found" }, 404);

  const updated = await updateReturning<typeof qaTestSessions.$inferSelect>(
    qaTestSessions,
    { status, feedback: feedback ?? session.feedback },
    eq(qaTestSessions.id, session.id),
  );

  return c.json({ qaSession: updated });
});
