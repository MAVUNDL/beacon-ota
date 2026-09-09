/**
 * Real integration tests — no mocks, no testcontainers: drives the actual Hono `app` in-process
 * (via `app.request()`, which Hono supports natively for exactly this — no HTTP server needs to
 * be bound) against the same local dev Postgres + local-fs storage the rest of this repo already
 * uses (`packages/db`'s default `DATABASE_URL`, `packages/providers`' default `local-fs` driver).
 * This is the "docker-compose-backed test suite" flagged as a good next step in the root README's
 * "Honest limitations" section — `packages/server/src/routes/releases.ts` (create/promote/rollback)
 * and `packages/server/src/lib/releaseRecovery.ts` (self-healing rollback) previously had ZERO
 * automated coverage; both were verified only by hand, live, on a real emulator. That live pass is
 * real and worth keeping (see the SDK README's "Self-healing rollback" section for exactly what it
 * proved that a test can't — a real signed bundle downloaded and applied by real native code on a
 * real device) but it isn't repeatable or fast, and it can't run in CI. This file is the safety net
 * for the parts of that same logic a test genuinely can check: the HTTP/DB layer's own correctness.
 *
 * Requires the docker-compose Postgres to be running (`pnpm docker:up` from the repo root) — same
 * as running the server for real. Creates one fresh, uniquely-named org per test run and deletes it
 * (cascading through users/apps/channels/releases) in `afterAll`, so re-running this file never
 * collides with itself or with real demo data sitting in the same database.
 */
import http from "node:http";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { apps, bundlingDb, closeBundlingDb, closeSystemDb, eq, organizations, systemDb } from "@beacon/db";
import { app } from "../index.js";
import { runRolloutRampTick } from "../lib/rolloutRampScheduler.js";
import { runScheduledReleaseTick } from "../lib/scheduledReleaseScheduler.js";

const HOUR_MS = 60 * 60 * 1000;

interface AuthedContext {
  token: string;
  orgId: string;
  appId: string;
  productionChannelId: string;
  stagingChannelId: string;
}

/** `body` is deliberately typed loosely (`any`) — this is test-only plumbing around dynamic JSON
 *  responses, and threading exact response types through every call site here would add ceremony
 *  without adding real safety (the assertions below are what actually check shape and values). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function jsonRequest(path: string, init: RequestInit & { token?: string } = {}): Promise<{ status: number; body: any }> {
  const { token, headers, ...rest } = init;
  const res = await app.request(path, {
    ...rest,
    headers: {
      ...(rest.body && !(rest.body instanceof FormData) ? { "content-type": "application/json" } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
  });
  const body = await res.json().catch(() => undefined);
  return { status: res.status, body };
}

/**
 * Real bundles are ~1 MB of mostly-unchanged JS between releases (confirmed on a real emulator —
 * see the SDK README's "Verified end-to-end" section, where a banner-color change produced a
 * 489-byte diff against a ~1 MB bundle). A short, mostly-different test string doesn't model that:
 * `createBundleDiff` only keeps a diff when it comes out smaller than 90% of the new bundle
 * (releases.ts's create-release handler), and a two-line diff of two ~20-byte strings has almost
 * nothing in common to COPY — the diff ends up *larger* than the tiny "bundle" itself. Padding with
 * a large shared prefix, changing only a small suffix, actually exercises the diff-savings path the
 * way a real bundle does.
 */
function releaseBundle(uniqueSuffix: string): FormData {
  const sharedPrefix = "x".repeat(5000);
  const text = `${sharedPrefix}\nconsole.log(${JSON.stringify(uniqueSuffix)});`;
  const form = new FormData();
  form.append("bundle", new Blob([Buffer.from(text)], { type: "application/javascript" }), "bundle.js");
  return form;
}

/**
 * A bundle shaped like real Metro output — `__d(function(g,r,i,a,m,e,d){...}, <id>, [<deps>])`
 * per module, no 4th (name) argument, exactly as confirmed against this project's own real
 * `--dev false` release bundles (see bundleDiff.ts's `splitBundleIntoModules` doc comment) — so
 * the server's per-module "Files changed" split has real module boundaries to find. Module 1 is
 * the one that differs between two calls with different `moduleOneSuffix`; modules 0 and 2 are
 * identical padding, standing in for the hundreds of genuinely-unchanged modules a real bundle
 * would have around a small real edit.
 */
function metroLikeBundle(moduleOneSuffix: string): FormData {
  const padding = "y".repeat(200);
  const text =
    `__d(function(g,r,i,a,m,e,d){var p="${padding}";},0,[]);` +
    `__d(function(g,r,i,a,m,e,d){console.log(${JSON.stringify(moduleOneSuffix)});},1,[]);` +
    `__d(function(g,r,i,a,m,e,d){var q="${padding}";},2,[]);`;
  const form = new FormData();
  form.append("bundle", new Blob([Buffer.from(text)], { type: "application/javascript" }), "bundle.js");
  return form;
}

describe("releases + self-healing rollback (real DB, real routes)", () => {
  let ctx: AuthedContext;

  beforeAll(async () => {
    const unique = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const signup = await jsonRequest("/api/v1/auth/signup", {
      method: "POST",
      body: JSON.stringify({
        orgName: `Test Org ${unique}`,
        name: "Test Owner",
        email: `test-${unique}@beacon.test`,
        password: "test-password-123",
      }),
    });
    expect(signup.status).toBe(200);
    const token = signup.body.token as string;
    const orgId = signup.body.org.id as string;

    const createApp = await jsonRequest("/api/v1/apps", {
      method: "POST",
      token,
      body: JSON.stringify({ name: "Test App", slug: `test-app-${unique}`, platform: "android", bundleId: "com.test.app" }),
    });
    expect(createApp.status).toBe(201);
    const appId = createApp.body.app.id as string;

    const channels = await jsonRequest(`/api/v1/apps/${appId}/channels`, { token });
    expect(channels.status).toBe(200);
    const production = channels.body.channels.find((c: { name: string }) => c.name === "production");
    const staging = channels.body.channels.find((c: { name: string }) => c.name === "staging");
    expect(production).toBeTruthy();
    expect(staging).toBeTruthy();

    ctx = { token, orgId, appId, productionChannelId: production.id, stagingChannelId: staging.id };
  });

  afterAll(async () => {
    // Two separate databases now (System: orgs/users; Bundling: apps/channels/releases/...) with
    // no real foreign key between them, so cleanup is two deletes, not one cascade. Deleting every
    // Bundling DB app with this org's id cascades through channels/releases/deploymentEvents/
    // devices/appMembers/qaTestSessions/rolloutRules (real same-DB FKs — see
    // `schema/bundling/postgres.ts`) and covers every app this test file created, not just
    // `ctx.appId` — several tests create their own extra apps for isolation. The org has no DELETE
    // route (deliberately — this isn't a real product operation), so this goes straight to the DB
    // rather than through the API.
    await bundlingDb.delete(apps).where(eq(apps.orgId, ctx.orgId));
    await systemDb.delete(organizations).where(eq(organizations.id, ctx.orgId));
    await closeBundlingDb();
    await closeSystemDb();
  });

  it("creates a release with no diff (nothing to diff against yet)", async () => {
    const res = await jsonRequest(`/api/v1/channels/${ctx.productionChannelId}/releases`, {
      method: "POST",
      token: ctx.token,
      body: releaseBundle("v1"),
    });
    expect(res.status).toBe(201);
    expect(res.body.release.label).toBe(1);
    expect(res.body.release.diffFromReleaseId).toBeNull();
    expect(res.body.release.signature).toBeTruthy(); // apps get a real Ed25519 keypair at creation
  });

  it("computes a real diff against the immediately preceding release", async () => {
    const res = await jsonRequest(`/api/v1/channels/${ctx.productionChannelId}/releases`, {
      method: "POST",
      token: ctx.token,
      body: releaseBundle("v1-with-a-small-change"),
    });
    expect(res.status).toBe(201);
    expect(res.body.release.label).toBe(2);
    expect(res.body.release.diffFromReleaseId).toBeTruthy();
    expect(res.body.release.diffSize).toBeGreaterThan(0);
    // A tiny text change should diff to something much smaller than the full bundle.
    expect(res.body.release.diffSize).toBeLessThan(res.body.release.bundleSize);
  });

  it("promotes a release into a different channel with byte-identical bundle+signature, no re-upload", async () => {
    const list = await jsonRequest(`/api/v1/channels/${ctx.productionChannelId}/releases?limit=1`, { token: ctx.token });
    const source = list.body.releases[0];

    const promoted = await jsonRequest(`/api/v1/releases/${source.id}/promote`, {
      method: "POST",
      token: ctx.token,
      body: JSON.stringify({ targetChannelId: ctx.stagingChannelId, rolloutPercentage: 50 }),
    });
    expect(promoted.status).toBe(201);
    expect(promoted.body.release.channelId).toBe(ctx.stagingChannelId);
    expect(promoted.body.release.label).toBe(1); // staging's own label sequence, independent of production's
    expect(promoted.body.release.bundleHash).toBe(source.bundleHash);
    expect(promoted.body.release.signature).toBe(source.signature);
    expect(promoted.body.release.rolloutPercentage).toBe(50);
    expect(promoted.body.release.promotedFromReleaseId).toBe(source.id);
  });

  it("rejects promoting a release into the channel it's already in", async () => {
    const list = await jsonRequest(`/api/v1/channels/${ctx.productionChannelId}/releases?limit=1`, { token: ctx.token });
    const source = list.body.releases[0];

    const res = await jsonRequest(`/api/v1/releases/${source.id}/promote`, {
      method: "POST",
      token: ctx.token,
      body: JSON.stringify({ targetChannelId: ctx.productionChannelId }),
    });
    expect(res.status).toBe(400);
  });

  it("self-heals on rollback: re-ships the last known-good release's exact bytes as a new, higher-labelled release", async () => {
    // Channel-local setup so this test doesn't depend on execution order against the earlier
    // ones: two releases in a row, then roll back the second.
    const good = await jsonRequest(`/api/v1/channels/${ctx.stagingChannelId}/releases`, {
      method: "POST",
      token: ctx.token,
      body: releaseBundle("good-build"),
    });
    expect(good.status).toBe(201);

    const bad = await jsonRequest(`/api/v1/channels/${ctx.stagingChannelId}/releases`, {
      method: "POST",
      token: ctx.token,
      body: releaseBundle("bad-build"),
    });
    expect(bad.status).toBe(201);
    expect(bad.body.release.label).toBe(good.body.release.label + 1);

    const rollback = await jsonRequest(`/api/v1/releases/${bad.body.release.id}/rollback`, {
      method: "POST",
      token: ctx.token,
    });
    expect(rollback.status).toBe(200);
    expect(rollback.body.release.status).toBe("rolled_back");
    expect(rollback.body.release.rolloutPercentage).toBe(0);

    const recovery = rollback.body.recoveryRelease;
    expect(recovery).toBeTruthy();
    expect(recovery.label).toBe(bad.body.release.label + 1); // higher than the bad release — must be, to ever be offered
    expect(recovery.rolloutPercentage).toBe(100);
    expect(recovery.bundleHash).toBe(good.body.release.bundleHash); // genuinely the good build's bytes
    expect(recovery.promotedFromReleaseId).toBe(good.body.release.id);
    expect(recovery.status).toBe("active");

    // The point of the whole feature: a device already stuck on the bad release must see the
    // recovery release offered on its very next check — not just as a row in the DB.
    const check = await app.request("/api/v1/check-for-update", {
      method: "POST",
      headers: { "content-type": "application/json", "x-beacon-key": await deviceApiKeyFor(ctx) },
      body: JSON.stringify({
        appId: ctx.appId,
        channel: "staging",
        currentVersion: "1.0",
        currentLabel: bad.body.release.label,
        deviceId: "test-device-stuck-on-bad-build",
        platform: "android",
      }),
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const checkBody: any = await check.json();
    expect(check.status).toBe(200);
    expect(checkBody.updateAvailable).toBe(true);
    expect(checkBody.release.label).toBe(recovery.label);
    expect(checkBody.release.hash).toBe(good.body.release.bundleHash);
  });

  it("does not self-heal when there is no earlier active release to recover to", async () => {
    const createApp = await jsonRequest("/api/v1/apps", {
      method: "POST",
      token: ctx.token,
      body: JSON.stringify({
        name: "Second Test App",
        slug: `test-app-solo-${Date.now()}`,
        platform: "android",
        bundleId: "com.test.solo",
      }),
    });
    const channels = await jsonRequest(`/api/v1/apps/${createApp.body.app.id}/channels`, { token: ctx.token });
    const production = channels.body.channels.find((c: { name: string }) => c.name === "production");

    const onlyRelease = await jsonRequest(`/api/v1/channels/${production.id}/releases`, {
      method: "POST",
      token: ctx.token,
      body: releaseBundle("solo-release"),
    });
    expect(onlyRelease.status).toBe(201);

    const rollback = await jsonRequest(`/api/v1/releases/${onlyRelease.body.release.id}/rollback`, {
      method: "POST",
      token: ctx.token,
    });
    expect(rollback.status).toBe(200);
    expect(rollback.body.recoveryRelease).toBeNull();
  });

  it("canary allowlist: an allowlisted device sees a release hidden from everyone else (0% rollout)", async () => {
    const canary = await jsonRequest(`/api/v1/channels/${ctx.productionChannelId}/releases`, {
      method: "POST",
      token: ctx.token,
      body: releaseBundle("canary-build"),
    });
    expect(canary.status).toBe(201);
    expect(canary.body.release.rolloutPercentage).toBe(10); // deploy's own default, not 0 — set explicitly below

    // Force it to a genuinely hidden 0% — allowlist is the only way in from here.
    await jsonRequest(`/api/v1/releases/${canary.body.release.id}`, {
      method: "PATCH",
      token: ctx.token,
      body: JSON.stringify({ rolloutPercentage: 0 }),
    });

    const add = await jsonRequest(`/api/v1/releases/${canary.body.release.id}/allowlist`, {
      method: "POST",
      token: ctx.token,
      body: JSON.stringify({ deviceIds: ["qa-device-1", "qa-device-2"] }),
    });
    expect(add.status).toBe(201);
    expect(add.body.deviceIds.sort()).toEqual(["qa-device-1", "qa-device-2"]);

    const apiKey = await deviceApiKeyFor(ctx);
    const baseCheck = {
      appId: ctx.appId,
      channel: "production",
      currentVersion: "1.0",
      currentLabel: canary.body.release.label - 1,
      platform: "android" as const,
    };

    const qaCheck = await app.request("/api/v1/check-for-update", {
      method: "POST",
      headers: { "content-type": "application/json", "x-beacon-key": apiKey },
      body: JSON.stringify({ ...baseCheck, deviceId: "qa-device-1" }),
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const qaBody: any = await qaCheck.json();
    expect(qaBody.updateAvailable).toBe(true);
    expect(qaBody.release.label).toBe(canary.body.release.label);

    const randomCheck = await app.request("/api/v1/check-for-update", {
      method: "POST",
      headers: { "content-type": "application/json", "x-beacon-key": apiKey },
      body: JSON.stringify({ ...baseCheck, deviceId: "some-random-non-qa-device" }),
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const randomBody: any = await randomCheck.json();
    expect(randomBody.updateAvailable).toBe(false); // 0% rollout, not allowlisted — correctly hidden

    const remove = await jsonRequest(`/api/v1/releases/${canary.body.release.id}/allowlist/qa-device-1`, {
      method: "DELETE",
      token: ctx.token,
    });
    expect(remove.status).toBe(200);
    expect(remove.body.deviceIds).toEqual(["qa-device-2"]);

    const afterRemoval = await app.request("/api/v1/check-for-update", {
      method: "POST",
      headers: { "content-type": "application/json", "x-beacon-key": apiKey },
      body: JSON.stringify({ ...baseCheck, deviceId: "qa-device-1" }),
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const afterRemovalBody: any = await afterRemoval.json();
    expect(afterRemovalBody.updateAvailable).toBe(false); // removed — back to ordinary 0% rollout
  });

  it("scheduled rollout ramp: climbs linearly over time and completes exactly at the target", async () => {
    const created = await jsonRequest(`/api/v1/channels/${ctx.productionChannelId}/releases`, {
      method: "POST",
      token: ctx.token,
      body: releaseBundle("ramp-target"),
    });
    const releaseId = created.body.release.id;

    const start = await jsonRequest(`/api/v1/releases/${releaseId}/ramp`, {
      method: "POST",
      token: ctx.token,
      body: JSON.stringify({ targetPercentage: 100, durationMs: HOUR_MS * 2 }),
    });
    expect(start.status).toBe(200);
    expect(start.body.release.rampFromPercentage).toBe(created.body.release.rolloutPercentage);
    expect(start.body.release.rampToPercentage).toBe(100);

    const startedAt = new Date(start.body.release.rampStartedAt);

    // Halfway through — a tick "now" one hour in should land roughly halfway to 100%.
    await runRolloutRampTick(new Date(startedAt.getTime() + HOUR_MS));
    const halfway = await jsonRequest(`/api/v1/releases/${releaseId}`, { token: ctx.token });
    expect(halfway.body.release.rolloutPercentage).toBeGreaterThan(created.body.release.rolloutPercentage);
    expect(halfway.body.release.rolloutPercentage).toBeLessThan(100);
    expect(halfway.body.release.rampStartedAt).toBeTruthy(); // still ramping — not complete yet

    // Past the full duration — should land exactly on the target and clear the ramp fields.
    await runRolloutRampTick(new Date(startedAt.getTime() + HOUR_MS * 3));
    const done = await jsonRequest(`/api/v1/releases/${releaseId}`, { token: ctx.token });
    expect(done.body.release.rolloutPercentage).toBe(100);
    expect(done.body.release.rampStartedAt).toBeNull();
    expect(done.body.release.rampFromPercentage).toBeNull();
  });

  it("cancelling a ramp stops it without reverting the percentage it already reached", async () => {
    const created = await jsonRequest(`/api/v1/channels/${ctx.productionChannelId}/releases`, {
      method: "POST",
      token: ctx.token,
      body: releaseBundle("ramp-cancel"),
    });
    const releaseId = created.body.release.id;

    const start = await jsonRequest(`/api/v1/releases/${releaseId}/ramp`, {
      method: "POST",
      token: ctx.token,
      body: JSON.stringify({ targetPercentage: 100, durationMs: HOUR_MS }),
    });
    const startedAt = new Date(start.body.release.rampStartedAt);
    await runRolloutRampTick(new Date(startedAt.getTime() + HOUR_MS / 2));

    const midway = await jsonRequest(`/api/v1/releases/${releaseId}`, { token: ctx.token });
    const percentageAtCancel = midway.body.release.rolloutPercentage;
    expect(percentageAtCancel).toBeGreaterThan(0);
    expect(percentageAtCancel).toBeLessThan(100);

    const cancel = await jsonRequest(`/api/v1/releases/${releaseId}/ramp`, { method: "DELETE", token: ctx.token });
    expect(cancel.status).toBe(200);
    expect(cancel.body.release.rampStartedAt).toBeNull();
    expect(cancel.body.release.rolloutPercentage).toBe(percentageAtCancel); // stayed put, didn't revert

    // A tick after cancellation must be a no-op for this release — nothing left to ramp.
    await runRolloutRampTick(new Date(startedAt.getTime() + HOUR_MS * 10));
    const afterTick = await jsonRequest(`/api/v1/releases/${releaseId}`, { token: ctx.token });
    expect(afterTick.body.release.rolloutPercentage).toBe(percentageAtCancel);
  });

  it("manual rollback immediately cancels an active ramp, and a later tick can't revive it", async () => {
    const created = await jsonRequest(`/api/v1/channels/${ctx.productionChannelId}/releases`, {
      method: "POST",
      token: ctx.token,
      body: releaseBundle("ramp-then-rollback"),
    });
    const releaseId = created.body.release.id;
    const start = await jsonRequest(`/api/v1/releases/${releaseId}/ramp`, {
      method: "POST",
      token: ctx.token,
      body: JSON.stringify({ targetPercentage: 100, durationMs: HOUR_MS }),
    });
    const startedAt = new Date(start.body.release.rampStartedAt);

    // Roll back while the ramp is still (in wall-clock terms) only halfway done.
    const rollback = await jsonRequest(`/api/v1/releases/${releaseId}/rollback`, { method: "POST", token: ctx.token });
    expect(rollback.status).toBe(200);
    expect(rollback.body.release.status).toBe("rolled_back");
    expect(rollback.body.release.rolloutPercentage).toBe(0);
    // The bug this fixes: previously nothing cleared these, so a rolled-back release still looked
    // "ramping" and the next tick would recompute a fresh (non-zero) rolloutPercentage for it.
    expect(rollback.body.release.rampStartedAt).toBeNull();
    expect(rollback.body.release.rampFromPercentage).toBeNull();

    // A tick landing well inside the ramp's original duration must be a complete no-op here.
    await runRolloutRampTick(new Date(startedAt.getTime() + HOUR_MS / 2));
    const afterTick = await jsonRequest(`/api/v1/releases/${releaseId}`, { token: ctx.token });
    expect(afterTick.body.release.rolloutPercentage).toBe(0);
    expect(afterTick.body.release.status).toBe("rolled_back");
  });

  it("pausing a release with an active ramp cancels the ramp immediately", async () => {
    const created = await jsonRequest(`/api/v1/channels/${ctx.productionChannelId}/releases`, {
      method: "POST",
      token: ctx.token,
      body: releaseBundle("ramp-then-pause"),
    });
    const releaseId = created.body.release.id;
    await jsonRequest(`/api/v1/releases/${releaseId}/ramp`, {
      method: "POST",
      token: ctx.token,
      body: JSON.stringify({ targetPercentage: 100, durationMs: HOUR_MS }),
    });

    const paused = await jsonRequest(`/api/v1/releases/${releaseId}`, {
      method: "PATCH",
      token: ctx.token,
      body: JSON.stringify({ status: "paused" }),
    });
    expect(paused.body.release.status).toBe("paused");
    expect(paused.body.release.rampStartedAt).toBeNull();
  });

  it("a manual rollout-percentage change cancels an active ramp, so the next tick can't overwrite it", async () => {
    const created = await jsonRequest(`/api/v1/channels/${ctx.productionChannelId}/releases`, {
      method: "POST",
      token: ctx.token,
      body: releaseBundle("ramp-then-manual-percentage"),
    });
    const releaseId = created.body.release.id;
    const start = await jsonRequest(`/api/v1/releases/${releaseId}/ramp`, {
      method: "POST",
      token: ctx.token,
      body: JSON.stringify({ targetPercentage: 50, durationMs: HOUR_MS }),
    });
    const startedAt = new Date(start.body.release.rampStartedAt);

    // The dashboard's "Promote to 100%" button does exactly this: a direct rolloutPercentage
    // write, independent of whatever ramp math would otherwise be in flight.
    const manual = await jsonRequest(`/api/v1/releases/${releaseId}`, {
      method: "PATCH",
      token: ctx.token,
      body: JSON.stringify({ rolloutPercentage: 100 }),
    });
    expect(manual.body.release.rolloutPercentage).toBe(100);
    expect(manual.body.release.rampStartedAt).toBeNull();

    // Without this fix, a tick here would recompute the ramp's own (lower) percentage and
    // silently undo the operator's manual override.
    await runRolloutRampTick(new Date(startedAt.getTime() + HOUR_MS / 2));
    const afterTick = await jsonRequest(`/api/v1/releases/${releaseId}`, { token: ctx.token });
    expect(afterTick.body.release.rolloutPercentage).toBe(100);
  });

  it("crash-triggered auto-rollback cancels an active ramp too", async () => {
    await jsonRequest(`/api/v1/apps/${ctx.appId}/auto-rollback-config`, {
      method: "PATCH",
      token: ctx.token,
      body: JSON.stringify({ minSampleSize: 2, crashRateThreshold: 0.5 }),
    });

    const created = await jsonRequest(`/api/v1/channels/${ctx.productionChannelId}/releases`, {
      method: "POST",
      token: ctx.token,
      body: releaseBundle("ramp-then-crash-rollback"),
    });
    const releaseId = created.body.release.id;
    const start = await jsonRequest(`/api/v1/releases/${releaseId}/ramp`, {
      method: "POST",
      token: ctx.token,
      body: JSON.stringify({ targetPercentage: 100, durationMs: HOUR_MS }),
    });
    const startedAt = new Date(start.body.release.rampStartedAt);

    const apiKey = await deviceApiKeyFor(ctx);
    for (let i = 0; i < 2; i++) {
      await app.request("/api/v1/report-status", {
        method: "POST",
        headers: { "content-type": "application/json", "x-beacon-key": apiKey },
        body: JSON.stringify({
          appId: ctx.appId,
          deviceId: `ramp-crash-device-${i}`,
          releaseId,
          event: "crash_detected",
        }),
      });
    }

    const afterCrash = await jsonRequest(`/api/v1/releases/${releaseId}`, { token: ctx.token });
    expect(afterCrash.body.release.status).toBe("rolled_back");
    expect(afterCrash.body.release.rolloutPercentage).toBe(0);
    expect(afterCrash.body.release.rampStartedAt).toBeNull();

    await runRolloutRampTick(new Date(startedAt.getTime() + HOUR_MS * 2));
    const afterTick = await jsonRequest(`/api/v1/releases/${releaseId}`, { token: ctx.token });
    expect(afterTick.body.release.rolloutPercentage).toBe(0);
  });

  it("per-app auto-rollback config overrides the global default", async () => {
    const patch = await jsonRequest(`/api/v1/apps/${ctx.appId}/auto-rollback-config`, {
      method: "PATCH",
      token: ctx.token,
      body: JSON.stringify({ minSampleSize: 2, crashRateThreshold: 0.5 }),
    });
    expect(patch.status).toBe(200);
    expect(patch.body.app.autoRollbackMinSampleSize).toBe(2);
    expect(patch.body.app.autoRollbackCrashRateThreshold).toBe(0.5);
    // Never leak the encrypted signing key through this endpoint either — same discipline as
    // every other apps.ts response.
    expect(patch.body.app.signingPrivateKeyEncrypted).toBeUndefined();

    const get = await jsonRequest(`/api/v1/apps/${ctx.appId}`, { token: ctx.token });
    expect(get.body.app.autoRollbackMinSampleSize).toBe(2);
    expect(get.body.app.autoRollbackCrashRateThreshold).toBe(0.5);
  });

  it("webhook fires with the right payload on both manual and crash-triggered rollback", async () => {
    const received: unknown[] = [];
    const server = http.createServer((req, res) => {
      let body = "";
      req.on("data", (chunk) => (body += chunk));
      req.on("end", () => {
        received.push(JSON.parse(body));
        res.writeHead(200).end();
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (address === null || typeof address === "string") throw new Error("expected a bound TCP address");
    const webhookUrl = `http://127.0.0.1:${address.port}/`;

    try {
      await jsonRequest(`/api/v1/apps/${ctx.appId}/auto-rollback-config`, {
        method: "PATCH",
        token: ctx.token,
        body: JSON.stringify({ webhookUrl, minSampleSize: 2, crashRateThreshold: 0.5 }),
      });

      // Manual rollback.
      const manualRelease = await jsonRequest(`/api/v1/channels/${ctx.productionChannelId}/releases`, {
        method: "POST",
        token: ctx.token,
        body: releaseBundle("webhook-manual"),
      });
      await jsonRequest(`/api/v1/releases/${manualRelease.body.release.id}/rollback`, {
        method: "POST",
        token: ctx.token,
      });

      await vi.waitFor(() => expect(received).toHaveLength(1));
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const manualPayload = received[0] as any;
      expect(manualPayload.event).toBe("rollback_manual");
      expect(manualPayload.release.id).toBe(manualRelease.body.release.id);
      expect(manualPayload.app.id).toBe(ctx.appId);

      // Crash-triggered rollback: two crash_detected reports against a fresh release should trip
      // the just-configured minSampleSize: 2 / crashRateThreshold: 0.5.
      const crashRelease = await jsonRequest(`/api/v1/channels/${ctx.productionChannelId}/releases`, {
        method: "POST",
        token: ctx.token,
        body: releaseBundle("webhook-auto"),
      });
      const apiKey = await deviceApiKeyFor(ctx);
      for (let i = 0; i < 2; i++) {
        await app.request("/api/v1/report-status", {
          method: "POST",
          headers: { "content-type": "application/json", "x-beacon-key": apiKey },
          body: JSON.stringify({
            appId: ctx.appId,
            deviceId: `crash-device-${i}`,
            releaseId: crashRelease.body.release.id,
            event: "crash_detected",
          }),
        });
      }

      await vi.waitFor(() => expect(received).toHaveLength(2));
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const autoPayload = received[1] as any;
      expect(autoPayload.event).toBe("rollback_auto");
      expect(autoPayload.release.id).toBe(crashRelease.body.release.id);
      expect(autoPayload.reason.crashCount).toBe(2);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("computes a real GitHub-style line diff (with word-level highlight) between a release and its predecessor", async () => {
    const before = await jsonRequest(`/api/v1/channels/${ctx.productionChannelId}/releases`, {
      method: "POST",
      token: ctx.token,
      body: releaseBundle("hello-world"),
    });
    const after = await jsonRequest(`/api/v1/channels/${ctx.productionChannelId}/releases`, {
      method: "POST",
      token: ctx.token,
      body: releaseBundle("goodbye-world"),
    });

    const diff = await jsonRequest(`/api/v1/releases/${after.body.release.id}/diff`, { token: ctx.token });
    expect(diff.status).toBe(200);
    expect(diff.body.available).toBe(true);
    expect(diff.body.comparedToReleaseId).toBe(before.body.release.id);
    expect(diff.body.comparedToLabel).toBe(before.body.release.label);
    expect(diff.body.beautified).toBe(true);
    expect(diff.body.stats.linesAdded).toBeGreaterThan(0);
    expect(diff.body.stats.linesRemoved).toBeGreaterThan(0);

    // Prove this is a genuine, line-based diff with real line numbers and word-level precision
    // within the changed line — not a placeholder or a whole-file "everything changed" blob.
    // "hello-world" vs "goodbye-world" share the "-world" token exactly, so a correct word-level
    // diff puts ONLY "hello"/"goodbye" as a highlighted ("changed") segment on the removed/added
    // line, with "-world" appearing as an unchanged segment on that same line — a cruder
    // whole-line diff would instead flag the entire line as changed with no inner distinction.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const hunks: any[] = diff.body.hunks;
    const allLines = hunks.flatMap((h) => h.lines);
    const removedLine = allLines.find((l: any) => l.type === "remove");
    const addedLine = allLines.find((l: any) => l.type === "add");
    expect(removedLine).toBeTruthy();
    expect(addedLine).toBeTruthy();
    expect(removedLine.oldLineNumber).toBeGreaterThan(0);
    expect(addedLine.newLineNumber).toBeGreaterThan(0);

    const removedChanged = removedLine.segments.filter((s: any) => s.changed).map((s: any) => s.text).join("");
    const removedUnchanged = removedLine.segments.filter((s: any) => !s.changed).map((s: any) => s.text).join("");
    const addedChanged = addedLine.segments.filter((s: any) => s.changed).map((s: any) => s.text).join("");
    expect(removedChanged).toContain("hello");
    expect(addedChanged).toContain("goodbye");
    expect(removedUnchanged).toContain("-world"); // precisely NOT flagged as changed — proves word-level precision

    const contextLine = allLines.find((l: any) => l.type === "context" && l.segments[0].text.includes("xxxx"));
    expect(contextLine).toBeTruthy(); // the shared padding prefix from releaseBundle() stayed unchanged context

    // This test bundle is plain text, not shaped like a real Metro bundle (no `__d(...)` module
    // registrations) — the per-module "Files changed" split should honestly decline rather than
    // guess, and the whole-bundle diff above is unaffected by that.
    expect(diff.body.files).toBeNull();
  });

  it("breaks the diff down by Metro module for the 'Files changed' view, listing only modules that actually changed", async () => {
    const before = await jsonRequest(`/api/v1/channels/${ctx.productionChannelId}/releases`, {
      method: "POST",
      token: ctx.token,
      body: metroLikeBundle("hello-module"),
    });
    const after = await jsonRequest(`/api/v1/channels/${ctx.productionChannelId}/releases`, {
      method: "POST",
      token: ctx.token,
      body: metroLikeBundle("goodbye-module"),
    });

    const diff = await jsonRequest(`/api/v1/releases/${after.body.release.id}/diff`, { token: ctx.token });
    expect(diff.status).toBe(200);
    expect(diff.body.available).toBe(true);

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const files: any[] = diff.body.files;
    expect(files).toBeTruthy();
    // Only module 1 actually changed — modules 0 and 2 are byte-identical padding and shouldn't
    // be listed at all, the same way GitHub's "Files changed" only lists files that differ.
    expect(files).toHaveLength(1);
    expect(files[0].moduleId).toBe(1);
    expect(files[0].status).toBe("modified");
    expect(files[0].stats.linesAdded).toBeGreaterThan(0);
    expect(files[0].stats.linesRemoved).toBeGreaterThan(0);

    const allLines = files[0].hunks.flatMap((h: any) => h.lines);
    const removedChanged = allLines
      .filter((l: any) => l.type === "remove")
      .flatMap((l: any) => l.segments)
      .filter((s: any) => s.changed)
      .map((s: any) => s.text)
      .join("");
    const addedChanged = allLines
      .filter((l: any) => l.type === "add")
      .flatMap((l: any) => l.segments)
      .filter((s: any) => s.changed)
      .map((s: any) => s.text)
      .join("");
    // Word-boundary precision carries through the per-module diff too: "hello"/"goodbye" are the
    // only changed tokens; "-module" is shared and correctly stays out of the changed segments.
    expect(removedChanged).toContain("hello");
    expect(addedChanged).toContain("goodbye");
  });

  it("shows a real per-file source diff — real paths, added and modified files — from a git-diff-shaped patch captured at deploy time", async () => {
    // Shaped exactly like real `git diff` output: a modified file (App.tsx) and a brand-new file
    // (components/Header.tsx), the same as `beacon deploy` would capture and upload as-is.
    const sourcePatch = [
      "diff --git a/App.tsx b/App.tsx",
      "index 1111111..2222222 100644",
      "--- a/App.tsx",
      "+++ b/App.tsx",
      "@@ -10,7 +10,7 @@ export default function App() {",
      "   return (",
      "     <View style={styles.banner}>",
      "-      <Text>Hello World</Text>",
      "+      <Text>Goodbye World</Text>",
      "     </View>",
      "   );",
      " }",
      "diff --git a/components/Header.tsx b/components/Header.tsx",
      "new file mode 100644",
      "index 0000000..3333333",
      "--- /dev/null",
      "+++ b/components/Header.tsx",
      "@@ -0,0 +1,3 @@",
      "+export function Header() {",
      "+  return null;",
      "+}",
      "",
    ].join("\n");

    const before = await jsonRequest(`/api/v1/channels/${ctx.productionChannelId}/releases`, {
      method: "POST",
      token: ctx.token,
      body: (() => {
        const form = releaseBundle("source-before");
        form.append("commitSha", "aaaa000");
        return form;
      })(),
    });
    const after = await jsonRequest(`/api/v1/channels/${ctx.productionChannelId}/releases`, {
      method: "POST",
      token: ctx.token,
      body: (() => {
        const form = releaseBundle("source-after");
        form.append("commitSha", "bbbb111");
        form.append("sourcePatch", sourcePatch);
        return form;
      })(),
    });

    const diff = await jsonRequest(`/api/v1/releases/${after.body.release.id}/source-diff`, { token: ctx.token });
    expect(diff.status).toBe(200);
    expect(diff.body.available).toBe(true);
    expect(diff.body.commitSha).toBe("bbbb111");
    expect(diff.body.comparedToLabel).toBe(before.body.release.label);

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const files: any[] = diff.body.files;
    expect(files).toHaveLength(2);

    const appFile = files.find((f) => f.newPath === "App.tsx");
    expect(appFile).toBeTruthy();
    expect(appFile.oldPath).toBe("App.tsx");
    expect(appFile.status).toBe("modified");
    expect(appFile.stats.linesAdded).toBe(1);
    expect(appFile.stats.linesRemoved).toBe(1);
    const appLines = appFile.hunks.flatMap((h: any) => h.lines);
    const removed = appLines.find((l: any) => l.type === "remove");
    const added = appLines.find((l: any) => l.type === "add");
    expect(removed.oldLineNumber).toBe(12);
    expect(added.newLineNumber).toBe(12);
    const removedChanged = removed.segments.filter((s: any) => s.changed).map((s: any) => s.text).join("");
    const addedChanged = added.segments.filter((s: any) => s.changed).map((s: any) => s.text).join("");
    // Real source, real word-level precision: only "Hello"/"Goodbye" actually changed within the
    // line — "World" and the surrounding JSX are shared and correctly stay out of the highlight.
    expect(removedChanged).toContain("Hello");
    expect(addedChanged).toContain("Goodbye");

    const headerFile = files.find((f) => f.newPath === "components/Header.tsx");
    expect(headerFile).toBeTruthy();
    expect(headerFile.oldPath).toBeNull(); // a genuinely new file has no "old" path
    expect(headerFile.status).toBe("added");
    expect(headerFile.stats.linesAdded).toBe(3);
    expect(headerFile.stats.linesRemoved).toBe(0);
  });

  it("source diff is unavailable when no commit was captured for the release", async () => {
    const release = await jsonRequest(`/api/v1/channels/${ctx.productionChannelId}/releases`, {
      method: "POST",
      token: ctx.token,
      body: releaseBundle("no-commit-captured"),
    });

    const diff = await jsonRequest(`/api/v1/releases/${release.body.release.id}/source-diff`, { token: ctx.token });
    expect(diff.status).toBe(200);
    expect(diff.body.available).toBe(false);
    expect(diff.body.reason).toMatch(/git checkout/i);
  });

  it("captures and serves a real project file snapshot — the whole project, not just what changed", async () => {
    const snapshot = [
      { path: "App.tsx", size: 42, binary: false, content: 'export default function App() {\n  return null;\n}\n' },
      { path: "components/Header.tsx", size: 20, binary: false, content: "export function Header() {}\n" },
      { path: "assets/icon.png", size: 1024, binary: true, content: null },
    ];
    const created = await jsonRequest(`/api/v1/channels/${ctx.productionChannelId}/releases`, {
      method: "POST",
      token: ctx.token,
      body: (() => {
        const form = releaseBundle("project-files-snapshot");
        form.append("commitSha", "cccc222");
        form.append("projectFiles", JSON.stringify(snapshot));
        return form;
      })(),
    });

    const list = await jsonRequest(`/api/v1/releases/${created.body.release.id}/project-files`, { token: ctx.token });
    expect(list.status).toBe(200);
    expect(list.body.available).toBe(true);
    expect(list.body.commitSha).toBe("cccc222");
    expect(list.body.files).toHaveLength(3);
    // The list is deliberately light — no `content` field, just enough to render a file tree.
    expect(list.body.files.every((f: any) => !("content" in f))).toBe(true); // eslint-disable-line @typescript-eslint/no-explicit-any
    const appEntry = list.body.files.find((f: any) => f.path === "App.tsx"); // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(appEntry.binary).toBe(false);
    const iconEntry = list.body.files.find((f: any) => f.path === "assets/icon.png"); // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(iconEntry.binary).toBe(true);

    // Fetching one real file's content on demand — the actual React Native source, not a diff.
    const content = await jsonRequest(
      `/api/v1/releases/${created.body.release.id}/project-files/content?path=${encodeURIComponent("components/Header.tsx")}`,
      { token: ctx.token },
    );
    expect(content.status).toBe(200);
    expect(content.body.content).toBe("export function Header() {}\n");

    // A binary file has no text content to serve.
    const binaryContent = await jsonRequest(
      `/api/v1/releases/${created.body.release.id}/project-files/content?path=${encodeURIComponent("assets/icon.png")}`,
      { token: ctx.token },
    );
    expect(binaryContent.status).toBe(400);
  });

  it("project files unavailable when no commit was captured for the release", async () => {
    const release = await jsonRequest(`/api/v1/channels/${ctx.productionChannelId}/releases`, {
      method: "POST",
      token: ctx.token,
      body: releaseBundle("project-files-no-commit"),
    });

    const result = await jsonRequest(`/api/v1/releases/${release.body.release.id}/project-files`, { token: ctx.token });
    expect(result.status).toBe(200);
    expect(result.body.available).toBe(false);
    expect(result.body.reason).toMatch(/git checkout/i);
  });

  it("?compareTo lets a release diff against ANY release of the same app, not just the auto-picked one", async () => {
    const staging = await jsonRequest(`/api/v1/channels/${ctx.stagingChannelId}/releases`, {
      method: "POST",
      token: ctx.token,
      body: releaseBundle("staging-compare-target"),
    });
    const production = await jsonRequest(`/api/v1/channels/${ctx.productionChannelId}/releases`, {
      method: "POST",
      token: ctx.token,
      body: releaseBundle("production-compare-source"),
    });

    // Without compareTo: auto-picks the immediately preceding release in the SAME channel —
    // whatever that happens to be for this shared test context, it is never the staging release
    // above, since auto-pick never crosses channels.
    const auto = await jsonRequest(`/api/v1/releases/${production.body.release.id}/diff`, { token: ctx.token });
    expect(auto.body.comparedToReleaseId).not.toBe(staging.body.release.id);

    // With compareTo: explicitly diffs against the staging release instead — a real cross-channel
    // comparison ("what's different between staging and production") the auto-pick can't do.
    const explicit = await jsonRequest(
      `/api/v1/releases/${production.body.release.id}/diff?compareTo=${staging.body.release.id}`,
      { token: ctx.token },
    );
    expect(explicit.status).toBe(200);
    expect(explicit.body.available).toBe(true);
    expect(explicit.body.comparedToReleaseId).toBe(staging.body.release.id);

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const hunks: any[] = explicit.body.hunks;
    const allText = hunks.flatMap((h) => h.lines.flatMap((l: any) => l.segments.map((s: any) => s.text))).join(""); // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(allText).toMatch(/staging-compare-target|production-compare-source/);
  });

  it("?compareTo rejects a release belonging to a different app", async () => {
    const production = await jsonRequest(`/api/v1/channels/${ctx.productionChannelId}/releases`, {
      method: "POST",
      token: ctx.token,
      body: releaseBundle("cross-app-guard"),
    });
    const otherApp = await jsonRequest("/api/v1/apps", {
      method: "POST",
      token: ctx.token,
      body: JSON.stringify({
        name: "Other App For Compare Guard",
        slug: `test-compare-guard-${Date.now()}`,
        platform: "android",
        bundleId: "com.test.compareguard",
      }),
    });
    const otherChannels = await jsonRequest(`/api/v1/apps/${otherApp.body.app.id}/channels`, { token: ctx.token });
    const otherProduction = otherChannels.body.channels.find((c: { name: string }) => c.name === "production");
    const otherRelease = await jsonRequest(`/api/v1/channels/${otherProduction.id}/releases`, {
      method: "POST",
      token: ctx.token,
      body: releaseBundle("cross-app-guard-other"),
    });

    const rejected = await jsonRequest(
      `/api/v1/releases/${production.body.release.id}/diff?compareTo=${otherRelease.body.release.id}`,
      { token: ctx.token },
    );
    expect(rejected.status).toBe(400);
  });

  it("diff is unavailable for the first release in a channel — nothing to compare against", async () => {
    const createApp = await jsonRequest("/api/v1/apps", {
      method: "POST",
      token: ctx.token,
      body: JSON.stringify({
        name: "Diff Solo App",
        slug: `test-diff-solo-${Date.now()}`,
        platform: "android",
        bundleId: "com.test.diffsolo",
      }),
    });
    const channels = await jsonRequest(`/api/v1/apps/${createApp.body.app.id}/channels`, { token: ctx.token });
    const production = channels.body.channels.find((c: { name: string }) => c.name === "production");

    const onlyRelease = await jsonRequest(`/api/v1/channels/${production.id}/releases`, {
      method: "POST",
      token: ctx.token,
      body: releaseBundle("solo-for-diff"),
    });

    const diff = await jsonRequest(`/api/v1/releases/${onlyRelease.body.release.id}/diff`, { token: ctx.token });
    expect(diff.status).toBe(200);
    expect(diff.body.available).toBe(false);
    expect(diff.body.comparedToReleaseId).toBeNull();
    expect(diff.body.reason).toMatch(/first release/i);
  });

  it("a release deployed into a requireApproval channel starts pending, blocks self-approval, and a teammate can approve it", async () => {
    const createApp = await jsonRequest("/api/v1/apps", {
      method: "POST",
      token: ctx.token,
      body: JSON.stringify({
        name: "Approval Gate App",
        slug: `test-approval-gate-${Date.now()}`,
        platform: "android",
        bundleId: "com.test.approvalgate",
      }),
    });
    const channels = await jsonRequest(`/api/v1/apps/${createApp.body.app.id}/channels`, { token: ctx.token });
    const production = channels.body.channels.find((c: { name: string }) => c.name === "production");

    const gated = await jsonRequest(`/api/v1/apps/${createApp.body.app.id}/channels/${production.id}`, {
      method: "PATCH",
      token: ctx.token,
      body: JSON.stringify({ requireApproval: true }),
    });
    expect(gated.status).toBe(200);
    expect(gated.body.channel.requireApproval).toBe(true);

    const created = await jsonRequest(`/api/v1/channels/${production.id}/releases`, {
      method: "POST",
      token: ctx.token,
      body: releaseBundle("gated-release"),
    });
    expect(created.status).toBe(201);
    expect(created.body.release.status).toBe("pending_approval");
    expect(created.body.release.promotedAt).toBeNull(); // never went live, so never "promoted"

    // The dashboard's Approve/Reject buttons disable themselves off `authorIsSelf`, never
    // `createdByUserId` — the server strips that field out of every GET response entirely (see
    // releases.ts's attachAuthorName) so there's nothing for a self-approval UI guard to compare
    // client-side. Confirm the field it actually reads is both present and correct for the creator.
    const asCreator = await jsonRequest(`/api/v1/releases/${created.body.release.id}`, { token: ctx.token });
    expect(asCreator.body.release.authorIsSelf).toBe(true);
    expect(asCreator.body.release.createdByUserId).toBeUndefined();

    // Blocked bypass: the release's own creator can't sidestep approval via the generic PATCH.
    const bypassAttempt = await jsonRequest(`/api/v1/releases/${created.body.release.id}`, {
      method: "PATCH",
      token: ctx.token,
      body: JSON.stringify({ status: "active" }),
    });
    expect(bypassAttempt.status).toBe(400);

    // Blocked self-approval: same user who created it can't approve it either.
    const selfApprove = await jsonRequest(`/api/v1/releases/${created.body.release.id}/approve`, {
      method: "POST",
      token: ctx.token,
    });
    expect(selfApprove.status).toBe(403);

    // A different teammate in the same org CAN approve it — and sees `authorIsSelf: false` on
    // the same release the creator saw `true` on above.
    const teammateToken = await secondTeammateToken(ctx, "approver");
    const asTeammate = await jsonRequest(`/api/v1/releases/${created.body.release.id}`, { token: teammateToken });
    expect(asTeammate.body.release.authorIsSelf).toBe(false);

    const approved = await jsonRequest(`/api/v1/releases/${created.body.release.id}/approve`, {
      method: "POST",
      token: teammateToken,
    });
    expect(approved.status).toBe(200);
    expect(approved.body.release.status).toBe("active");
    expect(approved.body.release.approvedByUserId).toBeTruthy();
    expect(approved.body.release.approvedByUserId).not.toBe(approved.body.release.createdByUserId);
    expect(approved.body.release.approvedAt).toBeTruthy();
    expect(approved.body.release.promotedAt).toBeTruthy(); // now genuinely live
  });

  it("rejecting a pending release parks it as disabled, without self-healing (it never shipped)", async () => {
    const createApp = await jsonRequest("/api/v1/apps", {
      method: "POST",
      token: ctx.token,
      body: JSON.stringify({
        name: "Approval Reject App",
        slug: `test-approval-reject-${Date.now()}`,
        platform: "android",
        bundleId: "com.test.approvalreject",
      }),
    });
    const channels = await jsonRequest(`/api/v1/apps/${createApp.body.app.id}/channels`, { token: ctx.token });
    const production = channels.body.channels.find((c: { name: string }) => c.name === "production");
    await jsonRequest(`/api/v1/apps/${createApp.body.app.id}/channels/${production.id}`, {
      method: "PATCH",
      token: ctx.token,
      body: JSON.stringify({ requireApproval: true }),
    });

    const created = await jsonRequest(`/api/v1/channels/${production.id}/releases`, {
      method: "POST",
      token: ctx.token,
      body: releaseBundle("gated-release-to-reject"),
    });
    expect(created.body.release.status).toBe("pending_approval");

    const teammateToken = await secondTeammateToken(ctx, "rejecter");
    const rejected = await jsonRequest(`/api/v1/releases/${created.body.release.id}/reject`, {
      method: "POST",
      token: teammateToken,
    });
    expect(rejected.status).toBe(200);
    expect(rejected.body.release.status).toBe("disabled");
    expect(rejected.body.release.rolloutPercentage).toBe(0);
  });

  it("blocks a deploy with a high-severity secret in the bundle, and --allow-secrets (ignoreSecretWarnings) overrides it", async () => {
    // AWS's own published example key from their docs — a real key *shape*, never a real secret.
    const bundleWithKey = () => {
      const form = new FormData();
      const text = `${"x".repeat(5000)}\nvar awsKey = "AKIAIOSFODNN7EXAMPLE";`;
      form.append("bundle", new Blob([Buffer.from(text)], { type: "application/javascript" }), "bundle.js");
      return form;
    };

    const blocked = await jsonRequest(`/api/v1/channels/${ctx.productionChannelId}/releases`, {
      method: "POST",
      token: ctx.token,
      body: bundleWithKey(),
    });
    expect(blocked.status).toBe(422);
    expect(blocked.body.findings).toHaveLength(1);
    expect(blocked.body.findings[0].kind).toBe("AWS Access Key ID");
    expect(blocked.body.findings[0].severity).toBe("high");
    // Redacted, not the real value — never round-trips the actual secret text back to the client.
    expect(blocked.body.findings[0].redacted).not.toBe("AKIAIOSFODNN7EXAMPLE");
    expect(blocked.body.findings[0].redacted).not.toContain("IOSFODNN7EXAMPLE");

    const overridden = (() => {
      const form = bundleWithKey();
      form.append("ignoreSecretWarnings", "true");
      return form;
    })();
    const created = await jsonRequest(`/api/v1/channels/${ctx.productionChannelId}/releases`, {
      method: "POST",
      token: ctx.token,
      body: overridden,
    });
    expect(created.status).toBe(201);
    expect(created.body.release.secretScanFindings).toHaveLength(1);
    expect(created.body.release.secretScanFindings[0].kind).toBe("AWS Access Key ID");
  });

  it("warns but does not block on a medium-severity-only finding", async () => {
    const form = new FormData();
    // Three base64url-looking segments — shaped like a JWT, medium severity only.
    const fakeJwt = "eyJhbGciOiJIUzI1NiJ9.eyJ1c2VySWQiOiJ0ZXN0In0.c2lnbmF0dXJlLXBsYWNlaG9sZGVyLXRleHQ";
    const text = `${"x".repeat(5000)}\nvar token = "${fakeJwt}";`;
    form.append("bundle", new Blob([Buffer.from(text)], { type: "application/javascript" }), "bundle.js");

    const created = await jsonRequest(`/api/v1/channels/${ctx.productionChannelId}/releases`, {
      method: "POST",
      token: ctx.token,
      body: form,
    });
    expect(created.status).toBe(201); // never blocked — medium severity only
    expect(created.body.release.secretScanFindings).toHaveLength(1);
    expect(created.body.release.secretScanFindings[0].kind).toBe("JSON Web Token");
    expect(created.body.release.secretScanFindings[0].severity).toBe("medium");
  });

  it("a release deployed with a future activateAt starts scheduled, invisible until its time, then goes active on tick", async () => {
    const activateAt = new Date(Date.now() + HOUR_MS);
    const form = releaseBundle("scheduled-release");
    form.append("activateAt", activateAt.toISOString());

    const created = await jsonRequest(`/api/v1/channels/${ctx.productionChannelId}/releases`, {
      method: "POST",
      token: ctx.token,
      body: form,
    });
    expect(created.status).toBe(201);
    expect(created.body.release.status).toBe("scheduled");
    expect(new Date(created.body.release.scheduledActivationAt).getTime()).toBe(activateAt.getTime());
    expect(created.body.release.promotedAt).toBeNull();

    // Before the scheduled time: a tick must be a complete no-op.
    await runScheduledReleaseTick(new Date(activateAt.getTime() - 1000));
    const stillScheduled = await jsonRequest(`/api/v1/releases/${created.body.release.id}`, { token: ctx.token });
    expect(stillScheduled.body.release.status).toBe("scheduled");

    // After the scheduled time: the tick activates it for real.
    await runScheduledReleaseTick(new Date(activateAt.getTime() + 1000));
    const activated = await jsonRequest(`/api/v1/releases/${created.body.release.id}`, { token: ctx.token });
    expect(activated.body.release.status).toBe("active");
    expect(activated.body.release.scheduledActivationAt).toBeNull();
    expect(activated.body.release.promotedAt).toBeTruthy();
  });

  it("approving a scheduled release in a gated channel moves it to 'scheduled', not straight to 'active'", async () => {
    const createApp = await jsonRequest("/api/v1/apps", {
      method: "POST",
      token: ctx.token,
      body: JSON.stringify({
        name: "Approval Plus Schedule App",
        slug: `test-approval-schedule-${Date.now()}`,
        platform: "android",
        bundleId: "com.test.approvalschedule",
      }),
    });
    const channels = await jsonRequest(`/api/v1/apps/${createApp.body.app.id}/channels`, { token: ctx.token });
    const production = channels.body.channels.find((c: { name: string }) => c.name === "production");
    await jsonRequest(`/api/v1/apps/${createApp.body.app.id}/channels/${production.id}`, {
      method: "PATCH",
      token: ctx.token,
      body: JSON.stringify({ requireApproval: true }),
    });

    const activateAt = new Date(Date.now() + HOUR_MS);
    const form = releaseBundle("gated-and-scheduled");
    form.append("activateAt", activateAt.toISOString());
    const created = await jsonRequest(`/api/v1/channels/${production.id}/releases`, {
      method: "POST",
      token: ctx.token,
      body: form,
    });
    // Approval gate takes priority over scheduling on creation.
    expect(created.body.release.status).toBe("pending_approval");
    expect(new Date(created.body.release.scheduledActivationAt).getTime()).toBe(activateAt.getTime());

    const teammateToken = await secondTeammateToken(ctx, "schedule-approver");
    const approved = await jsonRequest(`/api/v1/releases/${created.body.release.id}/approve`, {
      method: "POST",
      token: teammateToken,
    });
    // Approved, but the schedule still hasn't arrived — moves to "scheduled", not "active".
    expect(approved.body.release.status).toBe("scheduled");
    expect(approved.body.release.promotedAt).toBeNull();

    await runScheduledReleaseTick(new Date(activateAt.getTime() + 1000));
    const activated = await jsonRequest(`/api/v1/releases/${created.body.release.id}`, { token: ctx.token });
    expect(activated.body.release.status).toBe("active");
  });

  it("a manual status change cancels a pending schedule instead of letting a later tick reactivate it", async () => {
    const activateAt = new Date(Date.now() + HOUR_MS);
    const form = releaseBundle("scheduled-then-paused");
    form.append("activateAt", activateAt.toISOString());
    const created = await jsonRequest(`/api/v1/channels/${ctx.productionChannelId}/releases`, {
      method: "POST",
      token: ctx.token,
      body: form,
    });
    expect(created.body.release.status).toBe("scheduled");

    const paused = await jsonRequest(`/api/v1/releases/${created.body.release.id}`, {
      method: "PATCH",
      token: ctx.token,
      body: JSON.stringify({ status: "paused" }),
    });
    expect(paused.body.release.status).toBe("paused");
    expect(paused.body.release.scheduledActivationAt).toBeNull();

    // The release is no longer "scheduled", so a tick past the original time must leave it alone.
    await runScheduledReleaseTick(new Date(activateAt.getTime() + 1000));
    const afterTick = await jsonRequest(`/api/v1/releases/${created.body.release.id}`, { token: ctx.token });
    expect(afterTick.body.release.status).toBe("paused");
  });

  it("records real audit events for a create, a manual rollback, and a channel config change, readable via GET /apps/:appId/audit-log", async () => {
    const created = await jsonRequest(`/api/v1/channels/${ctx.productionChannelId}/releases`, {
      method: "POST",
      token: ctx.token,
      body: releaseBundle("audit-log-target"),
    });
    await jsonRequest(`/api/v1/releases/${created.body.release.id}/rollback`, { method: "POST", token: ctx.token });
    await jsonRequest(`/api/v1/apps/${ctx.appId}/channels/${ctx.productionChannelId}`, {
      method: "PATCH",
      token: ctx.token,
      body: JSON.stringify({ requireApproval: true }),
    });
    // A hair's-width delay before undoing the gate — `createdAt` is millisecond-precision (see
    // schema.ts's shared timestamp doc comments), and these two PATCHes plus their audit writes can
    // otherwise land in the same millisecond against a genuinely fast local backend (SQLite
    // in-process, no network round trip), making "newest first" ordering below ambiguous between
    // ties. This isn't a real product concern — a human toggling a setting twice is never actually
    // this fast — just test determinism against every dialect this suite runs against.
    await new Promise((resolve) => setTimeout(resolve, 5));
    // Undo that gate immediately — this test's shared production channel is reused by every other
    // test in this file, and leaving requireApproval on would break every one of them.
    await jsonRequest(`/api/v1/apps/${ctx.appId}/channels/${ctx.productionChannelId}`, {
      method: "PATCH",
      token: ctx.token,
      body: JSON.stringify({ requireApproval: false }),
    });

    const log = await jsonRequest(`/api/v1/apps/${ctx.appId}/audit-log?limit=500`, { token: ctx.token });
    expect(log.status).toBe(200);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const entries: any[] = log.body.entries;

    const createEntry = entries.find((e) => e.action === "release.create" && e.targetId === created.body.release.id);
    expect(createEntry).toBeTruthy();
    expect(createEntry.actorName).toBeTruthy(); // a real dashboard user, not "system"
    expect(createEntry.metadata.label).toBe(created.body.release.label);

    const rollbackEntry = entries.find(
      (e) => e.action === "release.rollback_manual" && e.targetId === created.body.release.id,
    );
    expect(rollbackEntry).toBeTruthy();

    const configEntries = entries.filter((e) => e.action === "channel.require_approval_changed");
    expect(configEntries.length).toBeGreaterThanOrEqual(2); // the on, then the off, above
    expect(configEntries[0].metadata.requireApproval).toBe(false); // newest first
    expect(configEntries[1].metadata.requireApproval).toBe(true);
  });

  it("crash-triggered auto-rollback records a system audit event (no actor, not a missing one)", async () => {
    await jsonRequest(`/api/v1/apps/${ctx.appId}/auto-rollback-config`, {
      method: "PATCH",
      token: ctx.token,
      body: JSON.stringify({ minSampleSize: 2, crashRateThreshold: 0.5 }),
    });
    const crashRelease = await jsonRequest(`/api/v1/channels/${ctx.productionChannelId}/releases`, {
      method: "POST",
      token: ctx.token,
      body: releaseBundle("audit-log-crash-target"),
    });
    const apiKey = await deviceApiKeyFor(ctx);
    for (let i = 0; i < 2; i++) {
      await app.request("/api/v1/report-status", {
        method: "POST",
        headers: { "content-type": "application/json", "x-beacon-key": apiKey },
        body: JSON.stringify({
          appId: ctx.appId,
          deviceId: `audit-crash-device-${i}`,
          releaseId: crashRelease.body.release.id,
          event: "crash_detected",
        }),
      });
    }

    const log = await jsonRequest(`/api/v1/apps/${ctx.appId}/audit-log?limit=500`, { token: ctx.token });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const entry = (log.body.entries as any[]).find(
      (e) => e.action === "release.rollback_auto" && e.targetId === crashRelease.body.release.id,
    );
    expect(entry).toBeTruthy();
    expect(entry.actorName).toBeNull(); // system-initiated, not a dashboard session
  });

  it("a CI-scoped deploy key can create a release with no dashboard session at all, recorded as CI in the audit log", async () => {
    const ciKey = await ciApiKeyFor(ctx, "github-actions");

    // No `token` at all here — a real CI pipeline never has a dashboard session, only this key,
    // sent the same way a session JWT would be (Authorization: Bearer), per requireSessionOrCiKey.
    const res = await app.request(`/api/v1/channels/${ctx.productionChannelId}/releases`, {
      method: "POST",
      headers: { authorization: `Bearer ${ciKey}` },
      body: releaseBundle("ci-deploy-target"),
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const body: any = await res.json();
    expect(res.status).toBe(201);
    expect(body.release.createdByUserId).toBeNull(); // no human behind this deploy
    expect(body.release.ciKeyName).toBe("github-actions"); // what the dashboard renders instead of "—"

    const log = await jsonRequest(`/api/v1/apps/${ctx.appId}/audit-log?limit=500`, { token: ctx.token });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const entry = (log.body.entries as any[]).find((e) => e.action === "release.create" && e.targetId === body.release.id);
    expect(entry).toBeTruthy();
    expect(entry.actorName).toBeNull(); // CI-initiated, same "no human" shape as a system action
    expect(entry.metadata.deployedVia).toBe("ci");
    expect(entry.metadata.ciKeyName).toBe("github-actions");
  });

  it("a device-scoped key cannot deploy, and a CI-scoped key cannot check for updates — scopes are enforced both ways", async () => {
    const deviceKey = await deviceApiKeyFor(ctx);
    const deviceKeyDeployAttempt = await app.request(`/api/v1/channels/${ctx.productionChannelId}/releases`, {
      method: "POST",
      headers: { authorization: `Bearer ${deviceKey}` },
      body: releaseBundle("device-key-should-not-deploy"),
    });
    expect(deviceKeyDeployAttempt.status).toBe(401);

    const ciKey = await ciApiKeyFor(ctx, "scope-cross-check");
    const ciKeyCheckForUpdateAttempt = await app.request("/api/v1/check-for-update", {
      method: "POST",
      headers: { "content-type": "application/json", "x-beacon-key": ciKey },
      body: JSON.stringify({
        appId: ctx.appId,
        channel: "production",
        currentVersion: "1.0",
        currentLabel: 0,
        deviceId: "scope-cross-check-device",
        platform: "android",
      }),
    });
    expect(ciKeyCheckForUpdateAttempt.status).toBe(401);
  });
});

/** Device-facing routes are authenticated by API key, not the dashboard session — mints a real
 *  one via the same route the dashboard itself uses, so the check-for-update assertion above
 *  exercises the actual production auth path rather than bypassing it. */
async function deviceApiKeyFor(ctx: AuthedContext): Promise<string> {
  const res = await app.request(`/api/v1/apps/${ctx.appId}/api-keys`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${ctx.token}` },
    body: JSON.stringify({ name: "test-key" }),
  });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const body: any = await res.json();
  return body.key as string;
}

/** A `scope: "ci"` key, for the deploy-token tests — same minting route as a device key, just with
 *  the scope a real CI/CD pipeline would actually request. */
async function ciApiKeyFor(ctx: AuthedContext, name: string): Promise<string> {
  const res = await app.request(`/api/v1/apps/${ctx.appId}/api-keys`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${ctx.token}` },
    body: JSON.stringify({ name, scope: "ci" }),
  });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const body: any = await res.json();
  return body.key as string;
}

/** Adds a second real user to the same org (via the actual invite endpoint, not a direct DB
 *  insert) and logs them in for a real session token — for tests proving a self-approval guard,
 *  where "any user" isn't good enough: it specifically has to be someone other than the release's
 *  own creator. */
async function secondTeammateToken(ctx: AuthedContext, label: string): Promise<string> {
  const email = `teammate-${label}-${Date.now()}@example.com`;
  const password = "password12345";
  await jsonRequest("/api/v1/orgs/me/members", {
    method: "POST",
    token: ctx.token,
    body: JSON.stringify({ name: `Teammate ${label}`, email, password, role: "member" }),
  });
  const login = await jsonRequest("/api/v1/auth/login", {
    method: "POST",
    body: JSON.stringify({ email, password }),
  });
  return login.body.token as string;
}
