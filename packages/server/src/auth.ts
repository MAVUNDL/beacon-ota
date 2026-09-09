import { randomBytes, scryptSync, timingSafeEqual, createHash } from "node:crypto";
import { SignJWT, jwtVerify } from "jose";
import type { Context, Next } from "hono";
import { env } from "./env.js";
import { systemDb, apiKeys as apiKeysTable, eq } from "@beacon/db";

const secretKey = new TextEncoder().encode(env.JWT_SECRET);

// ---------------------------------------------------------------------------
// Password hashing (scrypt, node:crypto — no external dep, no native build step)
// ---------------------------------------------------------------------------

export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString("hex");
  const hash = scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${hash}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [salt, hash] = stored.split(":");
  if (!salt || !hash) return false;
  const candidate = scryptSync(password, salt, 64);
  const expected = Buffer.from(hash, "hex");
  return candidate.length === expected.length && timingSafeEqual(candidate, expected);
}

// ---------------------------------------------------------------------------
// Dashboard session JWTs
// ---------------------------------------------------------------------------

export interface SessionClaims {
  userId: string;
  orgId: string;
  role: "owner" | "admin" | "member";
}

export async function signSession(claims: SessionClaims): Promise<string> {
  return new SignJWT({ ...claims })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime(env.JWT_EXPIRES_IN)
    .sign(secretKey);
}

export async function verifySession(token: string): Promise<SessionClaims> {
  const { payload } = await jwtVerify(token, secretKey);
  return payload as unknown as SessionClaims;
}

// ---------------------------------------------------------------------------
// OAuth `state` — CSRF protection + carrying which org/user is connecting through a redirect to a
// third party and back. This server keeps no session store between requests (dashboard sessions
// are themselves stateless JWTs), so "state" can't just be a random value stashed in memory the
// way a session-backed app would do it — it has to carry its own signed claims, the same trust
// mechanism as a session JWT, just short-lived and single-purpose. Used today by the GitHub OAuth
// flow (routes/integrations.ts); the shape is generic enough for whatever the next OAuth-based
// integration needs.
// ---------------------------------------------------------------------------

export interface OAuthStateClaims {
  orgId: string;
  userId: string;
}

/** 10 minutes — generous for a human to actually click through GitHub's authorize page, short
 *  enough that a leaked/logged `state` value is useless well before anyone could replay it. */
export async function signOAuthState(claims: OAuthStateClaims): Promise<string> {
  return new SignJWT({ ...claims }).setProtectedHeader({ alg: "HS256" }).setIssuedAt().setExpirationTime("10m").sign(secretKey);
}

export async function verifyOAuthState(token: string): Promise<OAuthStateClaims> {
  const { payload } = await jwtVerify(token, secretKey);
  return payload as unknown as OAuthStateClaims;
}

declare module "hono" {
  interface ContextVariableMap {
    session: SessionClaims;
    orgId: string;
    // Set only when a request was authenticated via a CI-scoped API key rather than a dashboard
    // session — see `requireSessionOrCiKey` below. Absent (not `undefined`-typed here, genuinely
    // never `.set()`) on every session-authenticated request, which is exactly what lets a route
    // handler tell "was there a human behind this" apart from "this came from a pipeline" by
    // checking whether `c.get("session")` is actually populated at runtime.
    ciKeyName: string;
  }
}

/** Dashboard route guard: requires `Authorization: Bearer <jwt>`, populates `c.get("session")`. */
export async function requireSession(c: Context, next: Next) {
  const header = c.req.header("authorization");
  const token = header?.startsWith("Bearer ") ? header.slice(7) : undefined;
  if (!token) return c.json({ error: "Missing bearer token" }, 401);

  try {
    const claims = await verifySession(token);
    c.set("session", claims);
    c.set("orgId", claims.orgId);
    await next();
  } catch {
    return c.json({ error: "Invalid or expired session" }, 401);
  }
}

// ---------------------------------------------------------------------------
// Device-facing API keys (X-Beacon-Key header) — a coarser-grained, longer-lived credential
// scoped to a single org, used only by the RN SDK's check-for-update / report-status calls.
// ---------------------------------------------------------------------------

const API_KEY_PREFIX_LENGTH = 8;

export function generateApiKey(): { fullKey: string; prefix: string; hash: string } {
  const raw = randomBytes(32).toString("base64url");
  const fullKey = `beacon_${raw}`;
  const prefix = fullKey.slice(0, API_KEY_PREFIX_LENGTH);
  const hash = createHash("sha256").update(fullKey).digest("hex");
  return { fullKey, prefix, hash };
}

export function hashApiKey(fullKey: string): string {
  return createHash("sha256").update(fullKey).digest("hex");
}

/** Device API guard: requires `X-Beacon-Key`, resolves it to the owning org. Requires `scope:
 *  "device"` explicitly — a CI-scoped deploy key must never double as a device credential, the
 *  same reason a device key must never work for a deploy (see `requireSessionOrCiKey` below). */
export async function requireApiKey(c: Context, next: Next) {
  const key = c.req.header("x-beacon-key");
  if (!key) return c.json({ error: "Missing X-Beacon-Key header" }, 401);

  const hash = hashApiKey(key);
  const row = await systemDb.query.apiKeys.findFirst({
    where: (t, { eq: eqFn, isNull, and }) => and(eqFn(t.keyHash, hash), isNull(t.revokedAt)),
  });
  if (!row || row.scope !== "device") return c.json({ error: "Invalid or revoked API key" }, 401);

  await systemDb.update(apiKeysTable).set({ lastUsedAt: new Date() }).where(eq(apiKeysTable.id, row.id));

  c.set("orgId", row.orgId);
  await next();
}

// ---------------------------------------------------------------------------
// CI/CD deploy keys — a pipeline running `beacon deploy` non-interactively (no human ever logs in;
// see packages/cli/src/commands/deploy.ts's `--token`/`BEACON_API_TOKEN` support) needs to
// authenticate the exact same `Authorization: Bearer <token>` way a dashboard session does, just
// with a different kind of token. This tries a real session first — a session JWT and a raw API
// key are never confusable (`jwtVerify` throws immediately on anything that isn't a well-formed,
// correctly-signed JWT) — and falls back to a `scope: "ci"` API key lookup only if that fails.
// Deliberately narrow where it's used (see index.ts): only the release-creation path, not the
// broader `/apps/*`/`/orgs/*` surface a real dashboard session can reach.
// ---------------------------------------------------------------------------

export async function requireSessionOrCiKey(c: Context, next: Next) {
  const header = c.req.header("authorization");
  const token = header?.startsWith("Bearer ") ? header.slice(7) : undefined;
  if (!token) return c.json({ error: "Missing bearer token" }, 401);

  try {
    const claims = await verifySession(token);
    c.set("session", claims);
    c.set("orgId", claims.orgId);
    await next();
    return;
  } catch {
    // Not a valid session — fall through and try it as a CI deploy key instead.
  }

  const hash = hashApiKey(token);
  const row = await systemDb.query.apiKeys.findFirst({
    where: (t, { eq: eqFn, isNull, and }) => and(eqFn(t.keyHash, hash), isNull(t.revokedAt)),
  });
  if (!row || row.scope !== "ci") {
    return c.json({ error: "Invalid or expired session, and not a valid CI/CD deploy key" }, 401);
  }

  await systemDb.update(apiKeysTable).set({ lastUsedAt: new Date() }).where(eq(apiKeysTable.id, row.id));
  c.set("orgId", row.orgId);
  c.set("ciKeyName", row.name);
  await next();
}
