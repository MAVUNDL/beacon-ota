import { z } from "zod";

const EnvSchema = z.object({
  PORT: z.coerce.number().int().positive().default(4000),
  DATABASE_URL: z.string().min(1).default("postgres://beacon:beacon@localhost:5432/beacon"),
  JWT_SECRET: z
    .string()
    .min(16, "JWT_SECRET must be at least 16 characters — set a real secret in production")
    .default("dev-only-insecure-secret-change-me"),
  JWT_EXPIRES_IN: z.string().default("7d"),
  /** 32-byte hex key used to encrypt each app's Ed25519 signing private key at rest (AES-256-GCM). */
  BEACON_MASTER_KEY: z
    .string()
    .regex(/^[0-9a-f]{64}$/i, "BEACON_MASTER_KEY must be 64 hex chars (32 bytes) — generate with `openssl rand -hex 32`")
    .default("0".repeat(64)),
  /** Where the dashboard is actually served — used to build the GitHub OAuth callback URL
   *  (`<BEACON_DASHBOARD_URL>/settings/integrations/github/callback`), which must exactly match
   *  what's registered on the GitHub OAuth App. Not used for anything security-sensitive (CORS
   *  here is wide open — see `app.use("*", cors())` in index.ts — this is purely "where do I send
   *  GitHub's redirect"). */
  BEACON_DASHBOARD_URL: z.string().url().default("http://localhost:3000"),
  /** GitHub OAuth App credentials — both unset (the default) means the GitHub integration simply
   *  doesn't appear as an option; nothing else in the app requires them. Register a GitHub OAuth
   *  App at github.com -> Settings -> Developer settings -> OAuth Apps, with its callback URL set
   *  to exactly `<BEACON_DASHBOARD_URL>/settings/integrations/github/callback`. */
  GITHUB_CLIENT_ID: z.string().optional(),
  GITHUB_CLIENT_SECRET: z.string().optional(),
});

export const env = EnvSchema.parse(process.env);
