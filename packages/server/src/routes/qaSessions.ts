import { Hono } from "hono";
import { z } from "zod";
import { zValidator } from "@hono/zod-validator";
import { bundlingDb, eq, insertReturning, qaTestSessions, updateReturning } from "@beacon/db";
import { addToAllowlist } from "../lib/rolloutRules.js";

type QaTestSessionRow = typeof qaTestSessions.$inferSelect;

/**
 * QA test-lab: lets a tester load a not-yet-rolled-out release inside the app (via the RN SDK's
 * "preview" mode, targeting a specific releaseId regardless of rollout_percentage) and record a
 * pass/fail verdict before an operator ramps rollout_percentage up for everyone else.
 *
 * Auth: requireSession is applied in index.ts against this router's concrete mount patterns
 * ("/releases/*", "/qa-sessions/*") directly on the top-level app — see index.ts's comment for
 * why a `"*"` on this router mounted at "/" isn't safely scoped by Hono and leaked into siblings.
 */
export const qaSessionRoutes = new Hono();

async function assertReleaseOwnedByOrg(releaseId: string, orgId: string) {
  const release = await bundlingDb.query.releases.findFirst({ where: (t, { eq: eqFn }) => eqFn(t.id, releaseId) });
  if (!release) return null;
  const channel = await bundlingDb.query.channels.findFirst({ where: (t, { eq: eqFn }) => eqFn(t.id, release.channelId) });
  if (!channel) return null;
  const app = await bundlingDb.query.apps.findFirst({
    where: (t, { eq: eqFn, and: andFn }) => andFn(eqFn(t.id, channel.appId), eqFn(t.orgId, orgId)),
  });
  if (!app) return null;
  return release;
}

qaSessionRoutes.get("/releases/:releaseId/qa-sessions", async (c) => {
  const release = await assertReleaseOwnedByOrg(c.req.param("releaseId"), c.get("orgId"));
  if (!release) return c.json({ error: "Not found" }, 404);

  const sessions = await bundlingDb.query.qaTestSessions.findMany({
    where: (t, { eq: eqFn }) => eqFn(t.releaseId, release.id),
    orderBy: (t, { desc }) => desc(t.createdAt),
  });
  return c.json({ qaSessions: sessions });
});

const CreateQaSessionSchema = z.object({ testerDeviceId: z.string().min(1) });

qaSessionRoutes.post(
  "/releases/:releaseId/qa-sessions",
  zValidator("json", CreateQaSessionSchema),
  async (c) => {
    const release = await assertReleaseOwnedByOrg(c.req.param("releaseId"), c.get("orgId"));
    if (!release) return c.json({ error: "Not found" }, 404);

    const { testerDeviceId } = c.req.valid("json");
    const session = await insertReturning<QaTestSessionRow>(qaTestSessions, {
      releaseId: release.id,
      testerDeviceId,
      status: "pending",
    });
    // Completes the mechanism this table was always meant to drive (see the module doc comment
    // above) — inviting a device to test a release also makes that release genuinely reachable by
    // it (via the RN SDK's QA preview modal, or even a normal check-for-update) regardless of
    // rolloutPercentage, the same way any other canary allowlist entry does. Without this, creating
    // a QA session recorded an invitation no device could actually act on.
    await addToAllowlist(release.id, [testerDeviceId]);
    return c.json({ qaSession: session }, 201);
  },
);

const UpdateQaSessionSchema = z.object({
  status: z.enum(["pending", "passed", "failed"]),
  feedback: z.string().optional(),
});

qaSessionRoutes.patch("/qa-sessions/:sessionId", zValidator("json", UpdateQaSessionSchema), async (c) => {
  const session = await bundlingDb.query.qaTestSessions.findFirst({
    where: (t, { eq: eqFn }) => eqFn(t.id, c.req.param("sessionId")),
  });
  if (!session) return c.json({ error: "Not found" }, 404);
  const release = await assertReleaseOwnedByOrg(session.releaseId, c.get("orgId"));
  if (!release) return c.json({ error: "Not found" }, 404);

  const body = c.req.valid("json");
  const updated = await updateReturning<QaTestSessionRow>(
    qaTestSessions,
    { status: body.status, feedback: body.feedback ?? session.feedback },
    eq(qaTestSessions.id, session.id),
  );

  return c.json({ qaSession: updated });
});
