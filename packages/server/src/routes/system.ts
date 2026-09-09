import { Hono } from "hono";
import { z } from "zod";
import { zValidator } from "@hono/zod-validator";
import { and, credentials, db, deleteAndCheck, eq, insertReturning, testCandidateConnection, type DbDriverCandidate } from "@beacon/db";
import { decryptSecret, encryptSecret } from "../lib/masterKey.js";
import { introspectSchema, listAppliedMigrations } from "../lib/systemIntrospection.js";

/**
 * Two related but genuinely different things live here:
 *
 * 1. A generic, encrypted-at-rest credential vault (`credentials` table — see its doc comment in
 *    `packages/db/src/schema/postgres.ts`). Today only `kind: "database"` is implemented: test a
 *    connection string live, then save it — but the table and this route's shape (list/create/
 *    delete per `kind`) are deliberately reusable for whatever the next integration needs to
 *    store a secret for.
 * 2. Read-only introspection of the *running* database's actual schema and applied-migration
 *    history (`systemIntrospection.ts`) — for the dashboard's "Database" settings page.
 *
 * Neither of these makes the running server switch which database it's actually connected to —
 * see `packages/db/src/client.ts`'s doc comment for why that's a boot-time choice a running
 * process can't safely hot-swap, the same as any self-hosted app with this shape.
 */
export const systemRoutes = new Hono();

const DbDriverSchema = z.enum(["postgres", "mysql", "sqlite"]);

systemRoutes.get("/system/schema", async (c) => {
  const tables = await introspectSchema();
  return c.json({ tables });
});

systemRoutes.get("/system/migrations", async (c) => {
  const migrations = await listAppliedMigrations();
  return c.json({ migrations });
});

const TestDatabaseCredentialSchema = z.object({
  driver: DbDriverSchema,
  connectionString: z.string().min(1),
});

// Live, ephemeral — connects, checks, disconnects. Never persists anything, so this is safe to
// call as many times as an operator wants while they're getting a connection string right.
systemRoutes.post("/credentials/database/test", zValidator("json", TestDatabaseCredentialSchema), async (c) => {
  const { driver, connectionString } = c.req.valid("json");
  const result = await testCandidateConnection(driver as DbDriverCandidate, connectionString);
  return c.json(result);
});

systemRoutes.get("/credentials/database", async (c) => {
  const orgId = c.get("orgId");
  const rows = await db.query.credentials.findMany({
    where: (t, { and: andFn, eq: eqFn }) => andFn(eqFn(t.orgId, orgId), eqFn(t.kind, "database")),
    orderBy: (t, { desc: descFn }) => descFn(t.createdAt),
    with: { createdBy: { columns: { name: true } } },
  });
  // Never returns `encryptedPayload` — the connection string (with its password) never leaves the
  // server once saved. The dashboard only ever needs to know a credential exists, its name, and
  // which dialect it's for.
  return c.json({
    credentials: rows.map((r) => ({
      id: r.id,
      name: r.name,
      driver: r.driver,
      createdByName: r.createdBy?.name ?? null,
      createdAt: r.createdAt,
    })),
  });
});

const CreateDatabaseCredentialSchema = z.object({
  name: z.string().min(1),
  driver: DbDriverSchema,
  connectionString: z.string().min(1),
});

systemRoutes.post("/credentials/database", zValidator("json", CreateDatabaseCredentialSchema), async (c) => {
  const orgId = c.get("orgId");
  const body = c.req.valid("json");

  const row = await insertReturning<typeof credentials.$inferSelect>(credentials, {
    orgId,
    kind: "database",
    name: body.name,
    driver: body.driver,
    encryptedPayload: encryptSecret(body.connectionString),
    createdByUserId: c.get("session").userId,
  });

  return c.json({ credential: { id: row.id, name: row.name, driver: row.driver, createdAt: row.createdAt } }, 201);
});

systemRoutes.delete("/credentials/database/:credentialId", async (c) => {
  const orgId = c.get("orgId");
  // Both conditions in the WHERE, not just the id — the same shape as every other delete route in
  // this codebase (apps.ts, etc.). Scoping by orgId only in the dashboard's own listing query
  // would NOT stop a different org's authenticated user from deleting this row directly by id;
  // the API itself has to enforce it.
  const deleted = await deleteAndCheck(credentials, and(eq(credentials.id, c.req.param("credentialId")), eq(credentials.orgId, orgId)));
  if (!deleted) return c.json({ error: "Not found" }, 404);
  return c.json({ deleted: true });
});

// Exported for a possible future "restore this saved connection's exact connection string" flow
// (e.g. a CLI command that reads it back to regenerate `.env` values) — not wired to any route
// yet, since nothing needs it, but decryptSecret earns its keep by existing for real use, not
// just symmetry with encryptSecret.
export function decryptCredentialPayload(encryptedPayload: string): string {
  return decryptSecret(encryptedPayload);
}
