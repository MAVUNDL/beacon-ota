/**
 * Real integration tests for the QA version-switcher's device-facing routes
 * (`packages/server/src/routes/qaPreview.ts`) — same style as `releases.test.ts`: drives the actual
 * Hono `app` in-process against real local dev Postgres, no mocks. Requires `pnpm docker:up`.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { apps, bundlingDb, closeBundlingDb, closeSystemDb, eq, organizations, systemDb } from "@beacon/db";
import { app } from "../index.js";

interface AuthedContext {
  token: string;
  orgId: string;
  appId: string;
  productionChannelId: string;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function jsonRequest(path: string, init: RequestInit & { token?: string; apiKey?: string } = {}): Promise<{ status: number; body: any }> {
  const { token, apiKey, headers, ...rest } = init;
  const res = await app.request(path, {
    ...rest,
    headers: {
      ...(rest.body && !(rest.body instanceof FormData) ? { "content-type": "application/json" } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(apiKey ? { "x-beacon-key": apiKey } : {}),
      ...headers,
    },
  });
  const body = await res.json().catch(() => undefined);
  return { status: res.status, body };
}

function releaseBundle(uniqueSuffix: string): FormData {
  const form = new FormData();
  form.append("bundle", new Blob([Buffer.from(`console.log(${JSON.stringify(uniqueSuffix)});`)], { type: "application/javascript" }), "bundle.js");
  return form;
}

async function deviceApiKeyFor(ctx: AuthedContext): Promise<string> {
  const res = await app.request(`/api/v1/apps/${ctx.appId}/api-keys`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${ctx.token}` },
    body: JSON.stringify({ name: "qa-preview-test-device-key" }),
  });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const body: any = await res.json();
  return body.key as string;
}

describe("QA version-switcher (real DB, real routes)", () => {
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
    const production = channels.body.channels.find((c: { name: string }) => c.name === "production");
    expect(production).toBeTruthy();

    ctx = { token, orgId, appId, productionChannelId: production.id };
  });

  afterAll(async () => {
    await bundlingDb.delete(apps).where(eq(apps.orgId, ctx.orgId));
    await systemDb.delete(organizations).where(eq(organizations.id, ctx.orgId));
    await closeBundlingDb();
    await closeSystemDb();
  });

  it("creating a QA session allowlists the device, and the device sees it via qa-preview/list — a device with no session sees nothing", async () => {
    const release = await jsonRequest(`/api/v1/channels/${ctx.productionChannelId}/releases`, {
      method: "POST",
      token: ctx.token,
      body: releaseBundle("qa-candidate-1"),
    });
    expect(release.status).toBe(201);
    const releaseId = release.body.release.id as string;

    const invited = await jsonRequest(`/api/v1/releases/${releaseId}/qa-sessions`, {
      method: "POST",
      token: ctx.token,
      body: JSON.stringify({ testerDeviceId: "qa-tester-device-1" }),
    });
    expect(invited.status).toBe(201);
    expect(invited.body.qaSession.status).toBe("pending");

    const apiKey = await deviceApiKeyFor(ctx);

    const invitedList = await jsonRequest("/api/v1/qa-preview/list", {
      method: "POST",
      apiKey,
      body: JSON.stringify({ appId: ctx.appId, deviceId: "qa-tester-device-1" }),
    });
    expect(invitedList.status).toBe(200);
    expect(invitedList.body.sessions).toHaveLength(1);
    expect(invitedList.body.sessions[0]).toMatchObject({
      releaseId,
      channelName: "production",
      status: "pending",
      isMandatory: false,
    });

    const uninvitedList = await jsonRequest("/api/v1/qa-preview/list", {
      method: "POST",
      apiKey,
      body: JSON.stringify({ appId: ctx.appId, deviceId: "some-other-device-never-invited" }),
    });
    expect(uninvitedList.status).toBe(200);
    expect(uninvitedList.body.sessions).toEqual([]);
  });

  it("an invited device can fetch the exact release regardless of rollout percentage; an uninvited device is refused", async () => {
    // A dedicated channel, not `ctx.productionChannelId` — this test asserts a normal
    // check-for-update sees NO release at all for an uninvited device, which only holds if no
    // *other* test's release (e.g. "qa-candidate-1" above, sitting at its default 10% rollout) is
    // also in the same channel where it could legitimately roll out to this device by chance.
    const newChannel = await jsonRequest(`/api/v1/apps/${ctx.appId}/channels`, {
      method: "POST",
      token: ctx.token,
      body: JSON.stringify({ name: "qa-preview-fetch-test" }),
    });
    expect(newChannel.status).toBe(201);
    const channelId = newChannel.body.channel.id as string;

    const release = await jsonRequest(`/api/v1/channels/${channelId}/releases`, {
      method: "POST",
      token: ctx.token,
      body: releaseBundle("qa-candidate-2"),
    });
    expect(release.status).toBe(201);
    const releaseId = release.body.release.id as string;
    // Set rollout to 0 after creation — this release should be completely invisible to a normal
    // check-for-update, and only reachable via the QA preview invitation below.
    await jsonRequest(`/api/v1/releases/${releaseId}`, {
      method: "PATCH",
      token: ctx.token,
      body: JSON.stringify({ rolloutPercentage: 0 }),
    });

    await jsonRequest(`/api/v1/releases/${releaseId}/qa-sessions`, {
      method: "POST",
      token: ctx.token,
      body: JSON.stringify({ testerDeviceId: "qa-tester-device-2" }),
    });

    const apiKey = await deviceApiKeyFor(ctx);

    const fetched = await jsonRequest("/api/v1/qa-preview/fetch", {
      method: "POST",
      apiKey,
      body: JSON.stringify({ appId: ctx.appId, deviceId: "qa-tester-device-2", releaseId }),
    });
    expect(fetched.status).toBe(200);
    expect(fetched.body.release).toMatchObject({ id: releaseId, isDiff: false });
    expect(typeof fetched.body.release.downloadUrl).toBe("string");

    const refused = await jsonRequest("/api/v1/qa-preview/fetch", {
      method: "POST",
      apiKey,
      body: JSON.stringify({ appId: ctx.appId, deviceId: "never-invited-device", releaseId }),
    });
    expect(refused.status).toBe(403);

    // A normal check-for-update from an uninvited device must still never see this 0%-rollout
    // release — the QA invitation is a separate, additional path in, not a change to the main one.
    const normalCheck = await jsonRequest("/api/v1/check-for-update", {
      method: "POST",
      apiKey,
      body: JSON.stringify({
        appId: ctx.appId,
        channel: "qa-preview-fetch-test",
        currentVersion: "1.0",
        currentLabel: 0,
        deviceId: "never-invited-device",
        platform: "android",
      }),
    });
    expect(normalCheck.status).toBe(200);
    expect(normalCheck.body.updateAvailable).toBe(false);
  });

  it("a device can submit its own pass/fail feedback, but never on a session belonging to a different device", async () => {
    const release = await jsonRequest(`/api/v1/channels/${ctx.productionChannelId}/releases`, {
      method: "POST",
      token: ctx.token,
      body: releaseBundle("qa-candidate-3"),
    });
    const releaseId = release.body.release.id as string;

    const invited = await jsonRequest(`/api/v1/releases/${releaseId}/qa-sessions`, {
      method: "POST",
      token: ctx.token,
      body: JSON.stringify({ testerDeviceId: "qa-tester-device-3" }),
    });
    const sessionId = invited.body.qaSession.id as string;

    const apiKey = await deviceApiKeyFor(ctx);

    const wrongDevice = await jsonRequest("/api/v1/qa-preview/feedback", {
      method: "POST",
      apiKey,
      body: JSON.stringify({ appId: ctx.appId, deviceId: "not-the-tester", sessionId, status: "passed" }),
    });
    expect(wrongDevice.status).toBe(404);

    const ownFeedback = await jsonRequest("/api/v1/qa-preview/feedback", {
      method: "POST",
      apiKey,
      body: JSON.stringify({
        appId: ctx.appId,
        deviceId: "qa-tester-device-3",
        sessionId,
        status: "failed",
        feedback: "Crashes on launch, verified from the device itself.",
      }),
    });
    expect(ownFeedback.status).toBe(200);
    expect(ownFeedback.body.qaSession).toMatchObject({
      id: sessionId,
      status: "failed",
      feedback: "Crashes on launch, verified from the device itself.",
    });

    // Reflected back through the dashboard's own read path too — this isn't a device-only shadow
    // copy of the verdict, it's the same row an operator sees in the Test Lab tab.
    const dashboardView = await jsonRequest(`/api/v1/releases/${releaseId}/qa-sessions`, { token: ctx.token });
    expect(dashboardView.body.qaSessions.find((s: { id: string }) => s.id === sessionId)).toMatchObject({ status: "failed" });
  });
});
