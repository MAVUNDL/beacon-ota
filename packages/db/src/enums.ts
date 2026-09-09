/**
 * The single source of truth for every "enum-shaped" column's allowed values, shared by all three
 * dialect schema files (`schema/postgres.ts`, `schema/mysql.ts`, `schema/sqlite.ts`).
 *
 * These used to be native Postgres enums (`pgEnum`) — real DB-level CHECK constraints. Going
 * multi-dialect meant giving that up: SQLite has no enum type at all, and MySQL's differs enough
 * (and migrates awkwardly — adding a value means an `ALTER TABLE ... MODIFY COLUMN`) that
 * maintaining three genuinely different enum mechanisms per dialect wasn't worth it for what's
 * ultimately a secondary safety net. Every one of these values was already validated by a zod
 * schema at the API boundary before ever reaching a query (see `packages/shared/src/types.ts` and
 * the per-route `z.object({...})` schemas in `packages/server/src/routes/*.ts`) — the database
 * constraint was defense-in-depth on top of that, not the primary gate. Plain `text` columns
 * typed via Drizzle's `.$type<T>()` keep the exact same compile-time safety the app already
 * relied on; what's lost is only the last-resort protection against a raw, hand-written SQL
 * statement that bypasses the application entirely, which nothing here ever does.
 */

export const PLATFORM_VALUES = ["ios", "android", "both"] as const;
export type PlatformValue = (typeof PLATFORM_VALUES)[number];

export const USER_ROLE_VALUES = ["owner", "admin", "member"] as const;
export type UserRoleValue = (typeof USER_ROLE_VALUES)[number];

export const RELEASE_STATUS_VALUES = [
  "active",
  "paused",
  "rolled_back",
  "disabled",
  // A release created in a channel with `channels.requireApproval` set — never served to devices
  // until a teammate other than its own creator approves it via `POST /releases/:id/approve`.
  "pending_approval",
  // Uploaded now, goes live automatically at `releases.scheduledActivationAt`.
  "scheduled",
] as const;
export type ReleaseStatusValue = (typeof RELEASE_STATUS_VALUES)[number];

export const DEPLOYMENT_EVENT_TYPE_VALUES = [
  "check",
  "download_start",
  "download_complete",
  "download_failed",
  "apply_success",
  "apply_fail",
  "rollback_auto",
  "rollback_manual",
  "crash_detected",
] as const;
export type DeploymentEventTypeValue = (typeof DEPLOYMENT_EVENT_TYPE_VALUES)[number];

export const ROLLOUT_RULE_TYPE_VALUES = ["percentage", "allowlist", "custom_key"] as const;
export type RolloutRuleTypeValue = (typeof ROLLOUT_RULE_TYPE_VALUES)[number];

export const QA_SESSION_STATUS_VALUES = ["pending", "passed", "failed"] as const;
export type QaSessionStatusValue = (typeof QA_SESSION_STATUS_VALUES)[number];

// `credentials.kind` — "database" (a Bundling DB connection string) and now "github" (an OAuth
// access token from the GitHub integration, see `packages/server/src/lib/github.ts`). Exactly the
// reuse this table's generic, `kind`-discriminated shape was built for — see each schema file's
// `credentials` table doc comment.
export const CREDENTIAL_KIND_VALUES = ["database", "github"] as const;
export type CredentialKindValue = (typeof CREDENTIAL_KIND_VALUES)[number];

// `apiKeys.scope` — "device" (the original, only kind until now: the RN SDK's check-for-update/
// report-status calls, X-Beacon-Key header) vs "ci" (a pipeline's non-interactive `beacon deploy`,
// Authorization: Bearer header — see `requireSessionOrCiKey` in packages/server/src/auth.ts). Two
// genuinely different trust boundaries sharing one table because the underlying mechanism (a
// hashed, revocable, named bearer credential) is identical either way; only what it's allowed to
// do differs, and that's exactly what this column gates.
export const API_KEY_SCOPE_VALUES = ["device", "ci"] as const;
export type ApiKeyScopeValue = (typeof API_KEY_SCOPE_VALUES)[number];
