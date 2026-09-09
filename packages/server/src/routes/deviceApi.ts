import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { and, bundlingDb, devices, releases, deploymentEvents, eq, systemDb, updateReturning, upsertReturning } from "@beacon/db";
import { CheckForUpdateRequestSchema, ReportStatusRequestSchema } from "@beacon/shared";
import { isReleaseAvailableToDevice, matchesRange, shouldAutoRollback } from "@beacon/core";
import { autoHealRollback } from "../lib/releaseRecovery.js";
import { getAllowlistedDeviceIds } from "../lib/rolloutRules.js";
import { notifyRollback } from "../lib/webhooks.js";
import { CLEARED_RAMP_FIELDS } from "../lib/rolloutRampScheduler.js";
import { recordAuditEvent } from "../lib/auditLog.js";

/**
 * The two endpoints the RN SDK actually calls at runtime (packages/sdk-react-native). Auth is
 * `X-Beacon-Key` (see requireApiKey in ../auth.ts), not the dashboard's JWT.
 *
 * Auth: requireApiKey is applied in index.ts against this router's exact concrete paths
 * ("/check-for-update", "/report-status") directly on the top-level app — see index.ts's comment
 * for the full story: a "*" on a wrapper (or on this router itself) mounted at "/" is NOT safely
 * scoped by Hono and leaked requireSession into this router, so no real device request could ever
 * have succeeded until this was fixed.
 */
export const deviceApiRoutes = new Hono();

deviceApiRoutes.post("/check-for-update", zValidator("json", CheckForUpdateRequestSchema), async (c) => {
  const orgId = c.get("orgId");
  const body = c.req.valid("json");

  const app = await bundlingDb.query.apps.findFirst({
    where: (t, { eq: eqFn, and: andFn }) => andFn(eqFn(t.id, body.appId), eqFn(t.orgId, orgId)),
  });
  if (!app) return c.json({ error: "App not found" }, 404);

  const channel = await bundlingDb.query.channels.findFirst({
    where: (t, { eq: eqFn, and: andFn }) => andFn(eqFn(t.appId, app.id), eqFn(t.name, body.channel)),
  });
  if (!channel) return c.json({ updateAvailable: false, release: null });

  await upsertReturning(
    devices,
    () =>
      bundlingDb.query.devices.findFirst({
        where: (t, { and: andFn, eq: eqFn }) => andFn(eqFn(t.appId, app.id), eqFn(t.deviceId, body.deviceId)),
      }),
    { appId: app.id, deviceId: body.deviceId, platform: body.platform, appVersion: body.currentVersion, osVersion: body.osVersion ?? null },
    { appVersion: body.currentVersion, osVersion: body.osVersion ?? null, lastSeenAt: new Date() },
  );

  const candidates = await bundlingDb.query.releases.findMany({
    where: (t, { eq: eqFn }) => eqFn(t.channelId, channel.id),
    orderBy: (t, { desc: descFn }) => descFn(t.label),
  });

  let chosen: (typeof candidates)[number] | null = null;
  for (const release of candidates) {
    if (release.label <= body.currentLabel) break; // releases are ordered desc by label; nothing older can help
    if (release.status !== "active") continue;
    if (!matchesRange(body.currentVersion, release.targetAppVersion)) continue;
    // Checked per-candidate, not just for `chosen` after the fact: an allowlisted device must see
    // a genuinely hidden (rolloutPercentage: 0) canary release, which `assignRollout` alone would
    // always reject regardless of allowlist membership — see @beacon/core's
    // `isReleaseAvailableToDevice` doc comment.
    const allowlistedDeviceIds = await getAllowlistedDeviceIds(release.id);
    if (!isReleaseAvailableToDevice(body.deviceId, release.id, release.rolloutPercentage, allowlistedDeviceIds)) continue;
    chosen = release;
    break;
  }

  if (!chosen) return c.json({ updateAvailable: false, release: null });

  // Only `name` is looked up (never the rest of the users row) — same care as releases.ts's
  // `attachAuthorName` helper, so the device-facing API can't leak anything beyond a display name.
  // A separate System DB query, not a relational `with: {...}`, because `createdByUserId` is a
  // soft reference across the system/bundling split — see `schema/bundling/postgres.ts`.
  const author = chosen.createdByUserId
    ? await systemDb.query.users.findFirst({ where: (t, { eq: eqFn }) => eqFn(t.id, chosen!.createdByUserId!), columns: { name: true } })
    : null;

  await bundlingDb.insert(deploymentEvents).values({
    releaseId: chosen.id,
    deviceId: body.deviceId,
    eventType: "check",
    metadata: { currentLabel: body.currentLabel, currentVersion: body.currentVersion },
  });

  // Only serve the diff if this device's current release is exactly the diff's base release —
  // otherwise it doesn't have the right bytes to patch against, so fall back to the full bundle.
  const useDiff = chosen.diffFromReleaseId !== null && chosen.diffUrl !== null && chosen.diffSize !== null
    ? candidates.find((r) => r.id === chosen!.diffFromReleaseId)?.label === body.currentLabel
    : false;

  return c.json({
    updateAvailable: true,
    release: {
      id: chosen.id,
      label: chosen.label,
      downloadUrl: useDiff ? chosen.diffUrl! : chosen.bundleUrl,
      isDiff: useDiff,
      hash: chosen.bundleHash,
      signature: chosen.signature,
      isMandatory: chosen.isMandatory,
      size: useDiff ? chosen.diffSize! : chosen.bundleSize,
      releaseNotes: chosen.description,
      author: author?.name ?? null,
    },
  });
});

deviceApiRoutes.post("/report-status", zValidator("json", ReportStatusRequestSchema), async (c) => {
  const orgId = c.get("orgId");
  const body = c.req.valid("json");

  const app = await bundlingDb.query.apps.findFirst({
    where: (t, { eq: eqFn, and: andFn }) => andFn(eqFn(t.id, body.appId), eqFn(t.orgId, orgId)),
  });
  if (!app) return c.json({ error: "App not found" }, 404);

  await bundlingDb.insert(deploymentEvents).values({
    releaseId: body.releaseId,
    deviceId: body.deviceId,
    eventType: body.event,
    metadata: body.metadata ?? {},
  });

  if (body.event === "apply_success") {
    await bundlingDb
      .update(devices)
      .set({ currentReleaseId: body.releaseId, lastSeenAt: new Date() })
      .where(and(eq(devices.appId, app.id), eq(devices.deviceId, body.deviceId)));
  }

  if (body.event === "crash_detected") {
    // Crash-aware auto-rollback: re-evaluate this release's crash rate on every crash report and
    // pull the ripcord server-side the moment it crosses threshold — see @beacon/core/autoRollback.ts.
    const release = await bundlingDb.query.releases.findFirst({ where: (t, { eq: eqFn }) => eqFn(t.id, body.releaseId) });
    if (release && release.status === "active") {
      const recentEvents = await bundlingDb.query.deploymentEvents.findMany({
        where: (t, { eq: eqFn }) => eqFn(t.releaseId, body.releaseId),
        columns: { eventType: true, createdAt: true },
      });
      // Per-app overrides (packages/server/src/routes/apps.ts's PATCH /:appId/auto-rollback-config)
      // — null fields here mean "use AUTO_ROLLBACK_DEFAULTS", not "disabled". Previously this call
      // passed no options at all, so every app was permanently stuck on the single global default
      // regardless of what shouldAutoRollback's own signature already supported.
      const verdict = shouldAutoRollback(recentEvents, {
        minSampleSize: app.autoRollbackMinSampleSize ?? undefined,
        crashRateThreshold: app.autoRollbackCrashRateThreshold ?? undefined,
        observationWindowMs: app.autoRollbackObservationWindowMs ?? undefined,
      });
      if (verdict.shouldRollback) {
        // `eq(releases.status, "active")` in the WHERE (not just the SET) doubles as an
        // optimistic-concurrency guard: two crash reports evaluating true at nearly the same
        // moment would otherwise both try to roll back and both self-heal, creating a duplicate
        // recovery release. Only the request whose UPDATE actually flipped a row (checked via
        // `updateReturning`'s result, not assumed) goes on to call autoHealRollback below.
        const rolledBack = await updateReturning<typeof releases.$inferSelect>(
          releases,
          { status: "rolled_back", rolloutPercentage: 0, ...CLEARED_RAMP_FIELDS },
          and(eq(releases.id, body.releaseId), eq(releases.status, "active")),
        );
        if (rolledBack) {
          await bundlingDb.insert(deploymentEvents).values({
            releaseId: body.releaseId,
            deviceId: "__server__",
            eventType: "rollback_auto",
            metadata: { reason: "crash_rate_threshold", ...verdict },
          });
          // Same self-healing as a manual rollback (see releaseRecovery.ts's doc comment) — a
          // crash-triggered rollback benefits from it exactly as much as an operator-triggered
          // one. No session/user here (this endpoint is API-key-authenticated, device-facing, not
          // a logged-in dashboard user), hence `createdByUserId: null`.
          const recoveryRelease = await autoHealRollback(app.id, release.channelId, rolledBack, null);
          await notifyRollback(app.webhookUrl, {
            event: "rollback_auto",
            app: { id: app.id, slug: app.slug, name: app.name },
            release: { id: release.id, label: release.label, channelId: release.channelId },
            reason: { crashRate: verdict.crashRate, sampleSize: verdict.sampleSize, crashCount: verdict.crashCount },
            recoveryRelease: recoveryRelease ? { id: recoveryRelease.id, label: recoveryRelease.label } : null,
            occurredAt: new Date().toISOString(),
          });
          // System-initiated, not a dashboard session — actorUserId: null is the real, meaningful
          // value here (see auditLog.ts's module doc comment), not a missing field.
          await recordAuditEvent({
            orgId: app.orgId,
            appId: app.id,
            actorUserId: null,
            action: "release.rollback_auto",
            targetType: "release",
            targetId: release.id,
            metadata: { label: release.label, ...verdict, recoveryLabel: recoveryRelease?.label ?? null },
          });
        }
      }
    }
  }

  return c.json({ ok: true });
});
