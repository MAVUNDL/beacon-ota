import { Hono } from "hono";
import { z } from "zod";
import { zValidator } from "@hono/zod-validator";
import { systemDb, systemInsertReturning, users } from "@beacon/db";
import { hashPassword } from "../auth.js";

type UserRow = typeof users.$inferSelect;

// Auth: requireSession is applied in index.ts against this router's concrete mount pattern
// ("/orgs/*") directly on the top-level app — see index.ts's comment for why a `"*"` on this
// router mounted at "/" isn't safely scoped by Hono and leaked into siblings.
export const orgsRoutes = new Hono();

orgsRoutes.get("/me", async (c) => {
  const orgId = c.get("orgId");
  const org = await systemDb.query.organizations.findFirst({ where: (t, { eq }) => eq(t.id, orgId) });
  if (!org) return c.json({ error: "Not found" }, 404);

  const members = await systemDb.query.users.findMany({
    where: (t, { eq }) => eq(t.orgId, orgId),
    columns: { id: true, name: true, email: true, role: true, createdAt: true },
  });

  return c.json({ org, members });
});

const InviteMemberSchema = z.object({
  name: z.string().min(1),
  email: z.string().email(),
  password: z.string().min(8),
  role: z.enum(["admin", "member"]).default("member"),
});

orgsRoutes.post("/me/members", zValidator("json", InviteMemberSchema), async (c) => {
  const orgId = c.get("orgId");
  const session = c.get("session");
  if (session.role !== "owner" && session.role !== "admin") {
    return c.json({ error: "Only owners and admins can add members" }, 403);
  }

  const body = c.req.valid("json");
  const existing = await systemDb.query.users.findFirst({ where: (t, { eq }) => eq(t.email, body.email) });
  if (existing) return c.json({ error: "A user with that email already exists" }, 409);

  const created = await systemInsertReturning<UserRow>(users, {
    orgId,
    name: body.name,
    email: body.email,
    passwordHash: hashPassword(body.password),
    role: body.role,
  });
  // Never let the password hash leave the server, same care as every other "just created" row
  // that carries a secret (apps.ts's signingPrivateKeyEncrypted, api key's keyHash).
  const { passwordHash: _omit, ...member } = created;

  return c.json({ member }, 201);
});
