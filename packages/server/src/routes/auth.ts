import { Hono } from "hono";
import { z } from "zod";
import { zValidator } from "@hono/zod-validator";
import { systemDb, systemInsertReturning, organizations, users } from "@beacon/db";
import { hashPassword, requireSession, signSession, verifyPassword } from "../auth.js";

export const authRoutes = new Hono();

type OrganizationRow = typeof organizations.$inferSelect;
type UserRow = typeof users.$inferSelect;

const SignupSchema = z.object({
  orgName: z.string().min(2),
  name: z.string().min(1),
  email: z.string().email(),
  password: z.string().min(8),
});

authRoutes.post("/signup", zValidator("json", SignupSchema), async (c) => {
  const { orgName, name, email, password } = c.req.valid("json");

  const existing = await systemDb.query.users.findFirst({ where: (t, { eq: eqFn }) => eqFn(t.email, email) });
  if (existing) return c.json({ error: "An account with that email already exists" }, 409);

  const slug = orgName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)/g, "");

  const org = await systemInsertReturning<OrganizationRow>(organizations, { name: orgName, slug });
  const user = await systemInsertReturning<UserRow>(users, {
    orgId: org.id,
    name,
    email,
    passwordHash: hashPassword(password),
    role: "owner",
  });

  const token = await signSession({ userId: user.id, orgId: org.id, role: "owner" });
  return c.json({ token, user: { id: user.id, name: user.name, email: user.email, role: user.role }, org });
});

const LoginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

authRoutes.post("/login", zValidator("json", LoginSchema), async (c) => {
  const { email, password } = c.req.valid("json");

  const user = await systemDb.query.users.findFirst({ where: (t, { eq: eqFn }) => eqFn(t.email, email) });
  if (!user || !verifyPassword(password, user.passwordHash)) {
    return c.json({ error: "Invalid email or password" }, 401);
  }

  const token = await signSession({ userId: user.id, orgId: user.orgId, role: user.role });
  return c.json({ token, user: { id: user.id, name: user.name, email: user.email, role: user.role } });
});

authRoutes.get("/me", requireSession, async (c) => {
  // FIX: this route reads c.get("session") but, unlike the dashboard-api group in index.ts,
  // authRoutes itself was never mounted behind `requireSession` — login/signup must stay public,
  // so the middleware needs to be applied per-route here rather than for the whole router. Before
  // this fix, `session` was always undefined and every /auth/me call returned 401 regardless of
  // whether a valid token was sent — found via the dashboard's real login flow, which calls this
  // immediately after login and broke on it.
  const session = c.get("session");
  const user = await systemDb.query.users.findFirst({ where: (t, { eq: eqFn }) => eqFn(t.id, session.userId) });
  if (!user) return c.json({ error: "Not found" }, 404);
  return c.json({ id: user.id, name: user.name, email: user.email, role: user.role, orgId: user.orgId });
});
