import { z } from "zod";

/**
 * Single source of truth for cross-package shapes (see SPEC.md). `packages/db` derives its
 * drizzle schema from these same enums/names, `packages/server` validates request bodies
 * against these zod schemas, and `packages/cli` / `apps/dashboard` / `sdk-react-native`
 * import the inferred TS types instead of redeclaring them.
 */

// ---------------------------------------------------------------------------
// Enums
// ---------------------------------------------------------------------------

export const PlatformEnum = z.enum(["ios", "android", "both"]);
export type Platform = z.infer<typeof PlatformEnum>;

export const UserRoleEnum = z.enum(["owner", "admin", "member"]);
export type UserRole = z.infer<typeof UserRoleEnum>;

export const ReleaseStatusEnum = z.enum([
  "active",
  "paused",
  "rolled_back",
  "disabled",
  // Created in a channel with requireApproval set — never served to devices until a teammate
  // other than its own creator approves it. See packages/server/src/routes/releases.ts's
  // POST /releases/:id/approve and /reject.
  "pending_approval",
  // Uploaded now, goes live automatically at a future scheduledActivationAt — see
  // packages/server/src/lib/scheduledReleaseScheduler.ts.
  "scheduled",
]);
export type ReleaseStatus = z.infer<typeof ReleaseStatusEnum>;

export const DeploymentEventTypeEnum = z.enum([
  "check",
  "download_start",
  "download_complete",
  "download_failed",
  "apply_success",
  "apply_fail",
  "rollback_auto",
  "rollback_manual",
  "crash_detected",
]);
export type DeploymentEventType = z.infer<typeof DeploymentEventTypeEnum>;

export const RolloutRuleTypeEnum = z.enum(["percentage", "allowlist", "custom_key"]);
export type RolloutRuleType = z.infer<typeof RolloutRuleTypeEnum>;

export const InstallModeEnum = z.enum(["immediate", "on_next_restart", "on_next_resume"]);
export type InstallMode = z.infer<typeof InstallModeEnum>;

export const QaSessionStatusEnum = z.enum(["pending", "passed", "failed"]);
export type QaSessionStatus = z.infer<typeof QaSessionStatusEnum>;

// ---------------------------------------------------------------------------
// Entities
// ---------------------------------------------------------------------------

export const OrganizationSchema = z.object({
  id: z.string().uuid(),
  name: z.string().min(1),
  slug: z.string().min(1),
  createdAt: z.coerce.date(),
});
export type Organization = z.infer<typeof OrganizationSchema>;

export const UserSchema = z.object({
  id: z.string().uuid(),
  orgId: z.string().uuid(),
  email: z.string().email(),
  name: z.string().min(1),
  role: UserRoleEnum,
  createdAt: z.coerce.date(),
});
export type User = z.infer<typeof UserSchema>;

export const ApiKeyScopeEnum = z.enum(["device", "ci"]);
export type ApiKeyScope = z.infer<typeof ApiKeyScopeEnum>;

export const ApiKeySchema = z.object({
  id: z.string().uuid(),
  orgId: z.string().uuid(),
  name: z.string().min(1),
  keyPrefix: z.string(),
  // "device" (the RN SDK's check-for-update/report-status) or "ci" (a pipeline's non-interactive
  // `beacon deploy`) — see packages/db/src/enums.ts's doc comment.
  scope: ApiKeyScopeEnum,
  createdAt: z.coerce.date(),
  lastUsedAt: z.coerce.date().nullable(),
  revokedAt: z.coerce.date().nullable(),
});
export type ApiKey = z.infer<typeof ApiKeySchema>;

export const AppSchema = z.object({
  id: z.string().uuid(),
  orgId: z.string().uuid(),
  name: z.string().min(1),
  slug: z.string().min(1),
  platform: PlatformEnum,
  bundleId: z.string().min(1),
  signingPublicKey: z.string().nullable(),
  // Per-app overrides for shouldAutoRollback (@beacon/core) — null means "use
  // AUTO_ROLLBACK_DEFAULTS" below, not "disabled".
  autoRollbackMinSampleSize: z.number().int().positive().nullable(),
  autoRollbackCrashRateThreshold: z.number().min(0).max(1).nullable(),
  autoRollbackObservationWindowMs: z.number().int().positive().nullable(),
  // Fired (best-effort) on rollback_manual/rollback_auto — null means "no webhook configured".
  webhookUrl: z.string().url().nullable(),
  // The GitHub repo this app's releases are linked to (Settings > Integrations > GitHub) — both
  // null until an operator links one. Independent of whether GitHub is even connected for the
  // org; a link can exist pointing at a repo the org's current GitHub connection can no longer see.
  githubOwner: z.string().nullable(),
  githubRepo: z.string().nullable(),
  createdAt: z.coerce.date(),
});
export type App = z.infer<typeof AppSchema>;

export const ChannelSchema = z.object({
  id: z.string().uuid(),
  appId: z.string().uuid(),
  name: z.string().min(1),
  // When true, every release created here starts as "pending_approval" instead of "active" — see
  // ReleaseStatusEnum's comment.
  requireApproval: z.boolean(),
  createdAt: z.coerce.date(),
});
export type Channel = z.infer<typeof ChannelSchema>;

export const ReleaseSchema = z.object({
  id: z.string().uuid(),
  channelId: z.string().uuid(),
  label: z.number().int().positive(),
  targetAppVersion: z.string().min(1), // semver range, e.g. ">=1.2.0 <2.0.0"
  bundleUrl: z.string().url(),
  bundleHash: z.string().length(64), // sha256 hex
  bundleSize: z.number().int().nonnegative(),
  diffFromReleaseId: z.string().uuid().nullable(),
  diffUrl: z.string().url().nullable(),
  diffSize: z.number().int().nonnegative().nullable(),
  signature: z.string().nullable(),
  isMandatory: z.boolean(),
  rolloutPercentage: z.number().int().min(0).max(100),
  status: ReleaseStatusEnum,
  description: z.string().nullable(),
  createdByUserId: z.string().uuid().nullable(),
  // Name of the `scope: "ci"` API key that created this release, or null for a real
  // dashboard/CLI session (or a system action, e.g. crash-triggered auto-rollback) — the field
  // the dashboard actually renders instead of a bare "—", since `createdByUserId` alone can't
  // tell those two null cases apart. See packages/db/src/schema/bundling/postgres.ts's comment.
  ciKeyName: z.string().nullable(),
  // Set once, by POST /releases/:id/approve, moving a release out of "pending_approval" — both
  // null for every release that was never gated, or one still awaiting approval.
  approvedByUserId: z.string().uuid().nullable(),
  approvedAt: z.coerce.date().nullable(),
  promotedFromReleaseId: z.string().uuid().nullable(),
  // Scheduled rollout ramp (@beacon/core's rolloutRamp.ts) — all four null means no ramp active.
  rampFromPercentage: z.number().int().min(0).max(100).nullable(),
  rampToPercentage: z.number().int().min(0).max(100).nullable(),
  rampDurationMs: z.number().int().positive().nullable(),
  rampStartedAt: z.coerce.date().nullable(),
  // Best-effort, captured client-side by `beacon deploy` from the git checkout it ran in — null
  // whenever that wasn't a git repo. See packages/server/src/lib/sourceDiff.ts.
  commitSha: z.string().nullable(),
  // Pattern-based secret scan of the uploaded bundle — null means nothing matched. See
  // packages/server/src/lib/secretScan.ts. A "high" severity finding blocks the deploy outright
  // unless overridden, so any finding stored here that survived to a real release is "medium", or
  // "high" the uploader explicitly chose to ship anyway.
  secretScanFindings: z
    .array(z.object({ kind: z.string(), severity: z.enum(["high", "medium"]), redacted: z.string() }))
    .nullable(),
  // Set whenever this release was created (or approved) with a future activation time — see
  // ReleaseStatusEnum's "scheduled" comment. Null once it's gone live, or if it was never scheduled.
  scheduledActivationAt: z.coerce.date().nullable(),
  createdAt: z.coerce.date(),
  promotedAt: z.coerce.date().nullable(),
});
export type Release = z.infer<typeof ReleaseSchema>;

export const DeviceSchema = z.object({
  id: z.string().uuid(),
  appId: z.string().uuid(),
  deviceId: z.string().min(1), // client-generated stable uuid
  platform: PlatformEnum,
  appVersion: z.string().min(1),
  osVersion: z.string().nullable(),
  firstSeenAt: z.coerce.date(),
  lastSeenAt: z.coerce.date(),
  currentReleaseId: z.string().uuid().nullable(),
});
export type Device = z.infer<typeof DeviceSchema>;

export const DeploymentEventSchema = z.object({
  id: z.string().uuid(),
  releaseId: z.string().uuid(),
  deviceId: z.string().min(1),
  eventType: DeploymentEventTypeEnum,
  metadata: z.record(z.unknown()).default({}),
  createdAt: z.coerce.date(),
});
export type DeploymentEvent = z.infer<typeof DeploymentEventSchema>;

export const RolloutRuleSchema = z.object({
  id: z.string().uuid(),
  releaseId: z.string().uuid(),
  ruleType: RolloutRuleTypeEnum,
  config: z.record(z.unknown()).default({}),
});
export type RolloutRule = z.infer<typeof RolloutRuleSchema>;

export const QaTestSessionSchema = z.object({
  id: z.string().uuid(),
  releaseId: z.string().uuid(),
  testerDeviceId: z.string().min(1),
  status: QaSessionStatusEnum,
  feedback: z.string().nullable(),
  createdAt: z.coerce.date(),
});
export type QaTestSession = z.infer<typeof QaTestSessionSchema>;

// ---------------------------------------------------------------------------
// Device-facing API payloads
// ---------------------------------------------------------------------------

export const CheckForUpdateRequestSchema = z.object({
  appId: z.string().uuid(),
  channel: z.string().min(1),
  currentVersion: z.string().min(1),
  currentLabel: z.number().int().nonnegative().default(0),
  deviceId: z.string().min(1),
  platform: PlatformEnum,
  osVersion: z.string().optional(),
});
export type CheckForUpdateRequest = z.infer<typeof CheckForUpdateRequestSchema>;

export const CheckForUpdateResponseSchema = z.object({
  updateAvailable: z.boolean(),
  release: z
    .object({
      id: z.string().uuid(),
      label: z.number().int(),
      downloadUrl: z.string().url(),
      isDiff: z.boolean(),
      hash: z.string(),
      signature: z.string().nullable(),
      isMandatory: z.boolean(),
      size: z.number().int(),
      // Added so a host app can build a "what's new" popup (see
      // packages/sdk-react-native's useBeaconUpdate()) without a second round-trip.
      // `releaseNotes` mirrors the release's own `description` field verbatim — renamed here
      // because "description" reads like metadata about the payload, not user-facing copy.
      releaseNotes: z.string().nullable(),
      // Display name of whoever created the release (`users.name`), or `null` when the release
      // predates this field, was created by a since-deleted user, or was pushed by a plain API
      // key with no attached session (see releases.ts's createdByUserId handling).
      author: z.string().nullable(),
    })
    .nullable(),
});
export type CheckForUpdateResponse = z.infer<typeof CheckForUpdateResponseSchema>;

export const ReportStatusRequestSchema = z.object({
  appId: z.string().uuid(),
  deviceId: z.string().min(1),
  releaseId: z.string().uuid(),
  event: DeploymentEventTypeEnum,
  metadata: z.record(z.unknown()).optional(),
});
export type ReportStatusRequest = z.infer<typeof ReportStatusRequestSchema>;

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** Crash-aware auto-rollback defaults (packages/core/src/autoRollback.ts). */
export const AUTO_ROLLBACK_DEFAULTS = {
  /** Minimum number of `apply_success` reports before evaluating a release at all. */
  minSampleSize: 10,
  /** crash_detected / apply_success ratio within the observation window that triggers rollback. */
  crashRateThreshold: 0.05,
  /** Only crashes reported within this many ms of apply_success count toward the ratio. */
  observationWindowMs: 5 * 60 * 1000,
} as const;

export const DEFAULT_ROLLOUT_PERCENTAGE = 10;
