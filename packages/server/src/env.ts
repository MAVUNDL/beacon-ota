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
});

export const env = EnvSchema.parse(process.env);
