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
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { closeDb, db, organizations } from "@beacon/db";
import { app } from "../index.js";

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
    // Deleting the org cascades through users/apps/channels/releases/deploymentEvents (see
    // packages/db/src/schema.ts's `onDelete: "cascade"` chain) — nothing else to clean up by hand.
    // The org has no DELETE route (deliberately — this isn't a real product operation), so this
    // goes straight to the DB rather than through the API.
    await db.delete(organizations).where(eq(organizations.id, ctx.orgId));
    await closeDb();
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
