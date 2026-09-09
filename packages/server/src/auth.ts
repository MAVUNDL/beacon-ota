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

/** Device API guard: requires `X-Beacon-Key`, resolves it to the owning org. */
export async function requireApiKey(c: Context, next: Next) {
  const key = c.req.header("x-beacon-key");
  if (!key) return c.json({ error: "Missing X-Beacon-Key header" }, 401);

  const hash = hashApiKey(key);
  const row = await systemDb.query.apiKeys.findFirst({
    where: (t, { eq: eqFn, isNull, and }) => and(eqFn(t.keyHash, hash), isNull(t.revokedAt)),
  });
  if (!row) return c.json({ error: "Invalid or revoked API key" }, 401);

  await systemDb.update(apiKeysTable).set({ lastUsedAt: new Date() }).where(eq(apiKeysTable.id, row.id));

  c.set("orgId", row.orgId);
  await next();
}
