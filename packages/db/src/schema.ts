import { relations } from "drizzle-orm";
import {
  boolean,
  doublePrecision,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

// See SPEC.md "Data model" — this file is the canonical, executable version of that section.

export const platformEnum = pgEnum("platform", ["ios", "android", "both"]);
export const userRoleEnum = pgEnum("user_role", ["owner", "admin", "member"]);
export const releaseStatusEnum = pgEnum("release_status", [
  "active",
  "paused",
  "rolled_back",
  "disabled",
  // A release created in a channel with `channels.requireApproval` set — never served to devices
  // (deviceApi.ts's checkForUpdate loop already only ever considers `status = "active"`, so this
  // needs no changes there) until a teammate other than its own creator approves it via
  // `POST /releases/:id/approve`. See that route in releases.ts for the self-approval guard.
  "pending_approval",
  // Uploaded now, goes live automatically at `releases.scheduledActivationAt` — also invisible to
  // devices until then, same mechanism as "pending_approval". See
  // packages/server/src/lib/scheduledReleaseScheduler.ts.
  "scheduled",
]);
export const deploymentEventTypeEnum = pgEnum("deployment_event_type", [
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
export const rolloutRuleTypeEnum = pgEnum("rollout_rule_type", [
  "percentage",
  "allowlist",
  "custom_key",
]);
export const qaSessionStatusEnum = pgEnum("qa_session_status", ["pending", "passed", "failed"]);

export const organizations = pgTable("organizations", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  slug: text("slug").notNull().unique(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const users = pgTable(
  "users",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    email: text("email").notNull(),
    name: text("name").notNull(),
    passwordHash: text("password_hash").notNull(),
    role: userRoleEnum("role").notNull().default("member"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex("users_email_unique_idx").on(table.email)],
);

export const apiKeys = pgTable("api_keys", {
  id: uuid("id").primaryKey().defaultRandom(),
  orgId: uuid("org_id")
    .notNull()
    .references(() => organizations.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  keyPrefix: text("key_prefix").notNull(),
  keyHash: text("key_hash").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
});

export const apps = pgTable(
  "apps",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    slug: text("slug").notNull(),
    platform: platformEnum("platform").notNull(),
    bundleId: text("bundle_id").notNull(),
    signingPublicKey: text("signing_public_key"),
    signingPrivateKeyEncrypted: text("signing_private_key_encrypted"),
    // Per-app overrides for @beacon/core's shouldAutoRollback — null means "use
    // AUTO_ROLLBACK_DEFAULTS" (packages/shared/src/types.ts). Previously a single hardcoded
    // global with no way to tune it per app; a low-traffic app may never reach the default
    // minSampleSize of 10 within a reasonable window, and a high-stakes app may want a stricter
    // crashRateThreshold than the default 5%.
    autoRollbackMinSampleSize: integer("auto_rollback_min_sample_size"),
    autoRollbackCrashRateThreshold: doublePrecision("auto_rollback_crash_rate_threshold"),
    autoRollbackObservationWindowMs: integer("auto_rollback_observation_window_ms"),
    // Fired (best-effort — see packages/server/src/lib/webhooks.ts) on rollback_manual and
    // rollback_auto deployment events. Null means "no webhook configured", not an error.
    webhookUrl: text("webhook_url"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex("apps_org_slug_unique_idx").on(table.orgId, table.slug)],
);

// Per-app collaborator membership — deliberately separate from `users.role` (which is org-wide).
// A user can be an org "member" overall but still hold "admin" on one specific app they own,
// or simply not appear here at all for apps outside their team. Membership here is *additive* to
// org role, not a replacement for it: `requireSession`'s org-scoping still gates which apps a user
// can even see (see server/src/routes/apps.ts); this table narrows further, per app, once an org
// has more than one team sharing it.
export const appMembers = pgTable(
  "app_members",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    appId: uuid("app_id")
      .notNull()
      .references(() => apps.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    role: userRoleEnum("role").notNull().default("member"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex("app_members_app_user_unique_idx").on(table.appId, table.userId)],
);

export const channels = pgTable(
  "channels",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    appId: uuid("app_id")
      .notNull()
      .references(() => apps.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    // Opt-in per channel (e.g. production, not staging) — when true, every release created here
    // starts as `status: "pending_approval"` instead of "active", regardless of the rollout
    // percentage requested at creation. See releases.ts's create-release handler and its
    // `POST /releases/:id/approve` / `POST /releases/:id/reject`.
    requireApproval: boolean("require_approval").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex("channels_app_name_unique_idx").on(table.appId, table.name)],
);

export const releases = pgTable(
  "releases",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    channelId: uuid("channel_id")
      .notNull()
      .references(() => channels.id, { onDelete: "cascade" }),
    label: integer("label").notNull(),
    targetAppVersion: text("target_app_version").notNull().default("*"),
    bundleUrl: text("bundle_url").notNull(),
    bundleHash: text("bundle_hash").notNull(),
    bundleSize: integer("bundle_size").notNull(),
    diffFromReleaseId: uuid("diff_from_release_id"),
    diffUrl: text("diff_url"),
    diffSize: integer("diff_size"),
    signature: text("signature"),
    isMandatory: boolean("is_mandatory").notNull().default(false),
    rolloutPercentage: integer("rollout_percentage").notNull().default(0),
    status: releaseStatusEnum("status").notNull().default("active"),
    description: text("description"),
    // Nullable + "set null" (not "cascade"): a release is a historical record of what was shipped
    // to real devices — deleting the user who created it should never delete or orphan-cascade the
    // release itself, just forget who it was.
    createdByUserId: uuid("created_by_user_id").references(() => users.id, { onDelete: "set null" }),
    // Set once, when `POST /releases/:id/approve` moves a release out of "pending_approval" — see
    // channels.requireApproval above. Both null for every release that was never gated, and for
    // one still awaiting approval.
    approvedByUserId: uuid("approved_by_user_id").references(() => users.id, { onDelete: "set null" }),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    // Set when a release is created directly by `promoteRelease` (see releases.ts) from another
    // release, rather than by uploading a fresh bundle — lets the dashboard/CLI show "promoted
    // from #N (staging)" instead of implying a brand-new upload.
    promotedFromReleaseId: uuid("promoted_from_release_id"),
    // Scheduled rollout ramp (packages/core/src/rolloutRamp.ts) — null fields mean "no ramp
    // active". Linear interpolation from rampFromPercentage to rampToPercentage over
    // rampDurationMs, starting at rampStartedAt; a background tick (packages/server/src/lib/
    // rolloutRampScheduler.ts) recomputes and persists rolloutPercentage as time passes, and
    // clears these four fields once the ramp completes (rolloutPercentage then just sits at
    // rampToPercentage like any manually-set rollout).
    rampFromPercentage: integer("ramp_from_percentage"),
    rampToPercentage: integer("ramp_to_percentage"),
    rampDurationMs: integer("ramp_duration_ms"),
    rampStartedAt: timestamp("ramp_started_at", { withTimezone: true }),
    // Real source, not the bundle: best-effort, captured client-side by `beacon deploy` from the
    // git checkout it was run in (never derived or guessed server-side — the server never sees
    // source, only the built bundle). `commitSha` is set whenever deploy ran inside any git repo;
    // `sourcePatch` (a real `git diff <previous release's commit>..HEAD` unified diff, size-capped
    // client-side — see packages/cli/src/commands/deploy.ts) additionally requires that previous
    // commit to still be available locally, which a shallow CI clone may not have. See
    // packages/server/src/lib/sourceDiff.ts for how this becomes the dashboard's "Source" tab /
    // `beacon releases source`.
    commitSha: text("commit_sha"),
    sourcePatch: text("source_patch"),
    // Server-side pattern scan of the uploaded bundle for accidentally-committed secrets (API
    // keys, private key blocks, ...) — see packages/server/src/lib/secretScan.ts. Null means
    // nothing matched; an empty array is never stored. Kept even after the release ships so the
    // dashboard can still show what was flagged, not just whoever ran `beacon deploy` at the time.
    secretScanFindings: jsonb("secret_scan_findings").$type<{ kind: string; severity: "high" | "medium"; redacted: string }[]>(),
    // Set whenever the release was created (or approved — see releases.ts's `approve` route) with
    // a future activation time. `scheduledReleaseScheduler.ts`'s background tick flips
    // status:"scheduled" to "active" the moment this passes; any manual status/rollout change in
    // the meantime clears it (see releases.ts's PATCH handler) since a manual override supersedes
    // the schedule, same convention as the rollout ramp's own cancel-on-manual-change rule.
    scheduledActivationAt: timestamp("scheduled_activation_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    promotedAt: timestamp("promoted_at", { withTimezone: true }),
  },
  (table) => [uniqueIndex("releases_channel_label_unique_idx").on(table.channelId, table.label)],
);

export const devices = pgTable(
  "devices",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    appId: uuid("app_id")
      .notNull()
      .references(() => apps.id, { onDelete: "cascade" }),
    deviceId: text("device_id").notNull(),
    platform: platformEnum("platform").notNull(),
    appVersion: text("app_version").notNull(),
    osVersion: text("os_version"),
    firstSeenAt: timestamp("first_seen_at", { withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
    currentReleaseId: uuid("current_release_id"),
  },
  (table) => [uniqueIndex("devices_app_device_unique_idx").on(table.appId, table.deviceId)],
);

export const deploymentEvents = pgTable("deployment_events", {
  id: uuid("id").primaryKey().defaultRandom(),
  releaseId: uuid("release_id")
    .notNull()
    .references(() => releases.id, { onDelete: "cascade" }),
  deviceId: text("device_id").notNull(),
  eventType: deploymentEventTypeEnum("event_type").notNull(),
  metadata: jsonb("metadata").notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const rolloutRules = pgTable("rollout_rules", {
  id: uuid("id").primaryKey().defaultRandom(),
  releaseId: uuid("release_id")
    .notNull()
    .references(() => releases.id, { onDelete: "cascade" }),
  ruleType: rolloutRuleTypeEnum("rule_type").notNull(),
  config: jsonb("config").notNull().default({}),
});

export const qaTestSessions = pgTable("qa_test_sessions", {
  id: uuid("id").primaryKey().defaultRandom(),
  releaseId: uuid("release_id")
    .notNull()
    .references(() => releases.id, { onDelete: "cascade" }),
  testerDeviceId: text("tester_device_id").notNull(),
  status: qaSessionStatusEnum("status").notNull().default("pending"),
  feedback: text("feedback"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * "Who did what, when" — team accountability for the actions that actually matter (rollbacks,
 * approvals, config changes that widen or narrow who can ship). Deliberately append-only from the
 * application's side (no update/delete route ever touches this table) and deliberately NOT a
 * catch-all activity feed: only the mutation routes that call `recordAuditEvent`
 * (packages/server/src/lib/auditLog.ts) write here, not every read or every minor field tweak —
 * an audit log nobody can find the signal in is worse than no audit log.
 */
export const auditLog = pgTable("audit_log", {
  id: uuid("id").primaryKey().defaultRandom(),
  orgId: uuid("org_id")
    .notNull()
    .references(() => organizations.id, { onDelete: "cascade" }),
  // Null for an org-level action with no single app (there are none yet, but the column doesn't
  // assume otherwise). "set null", not "cascade": an audit trail should outlive the app it was
  // about, the same reasoning as releases.createdByUserId outliving the user who created it.
  appId: uuid("app_id").references(() => apps.id, { onDelete: "set null" }),
  // Null for a system-initiated action — a crash-triggered auto-rollback, or a scheduled release
  // activating itself. Real, not a placeholder: half the value of an audit log is telling a human
  // action apart from an automatic one.
  actorUserId: uuid("actor_user_id").references(() => users.id, { onDelete: "set null" }),
  // A short, stable, dot-namespaced string — "release.rollback_manual", "release.approve" — not a
  // free-text sentence, so the dashboard/CLI can filter and group on it reliably.
  action: text("action").notNull(),
  targetType: text("target_type").notNull(),
  targetId: uuid("target_id"),
  // Whatever's useful for that specific action — a release label, a before/after value for a
  // config change, a crash rate. Shape varies by `action`; see auditLog.ts's call sites.
  metadata: jsonb("metadata").notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// ---------------------------------------------------------------------------
// Relations (used for drizzle's relational query API — db.query.apps.findMany({ with: {...} }))
// ---------------------------------------------------------------------------

export const organizationsRelations = relations(organizations, ({ many }) => ({
  users: many(users),
  apiKeys: many(apiKeys),
  apps: many(apps),
}));

export const appsRelations = relations(apps, ({ one, many }) => ({
  org: one(organizations, { fields: [apps.orgId], references: [organizations.id] }),
  channels: many(channels),
  devices: many(devices),
  members: many(appMembers),
}));

export const appMembersRelations = relations(appMembers, ({ one }) => ({
  app: one(apps, { fields: [appMembers.appId], references: [apps.id] }),
  user: one(users, { fields: [appMembers.userId], references: [users.id] }),
}));

export const channelsRelations = relations(channels, ({ one, many }) => ({
  app: one(apps, { fields: [channels.appId], references: [apps.id] }),
  releases: many(releases),
}));

export const releasesRelations = relations(releases, ({ one, many }) => ({
  channel: one(channels, { fields: [releases.channelId], references: [channels.id] }),
  diffFrom: one(releases, { fields: [releases.diffFromReleaseId], references: [releases.id] }),
  createdBy: one(users, { fields: [releases.createdByUserId], references: [users.id] }),
  events: many(deploymentEvents),
  rolloutRules: many(rolloutRules),
  qaTestSessions: many(qaTestSessions),
}));

export const devicesRelations = relations(devices, ({ one }) => ({
  app: one(apps, { fields: [devices.appId], references: [apps.id] }),
  currentRelease: one(releases, {
    fields: [devices.currentReleaseId],
    references: [releases.id],
  }),
}));

export const deploymentEventsRelations = relations(deploymentEvents, ({ one }) => ({
  release: one(releases, { fields: [deploymentEvents.releaseId], references: [releases.id] }),
}));

export const auditLogRelations = relations(auditLog, ({ one }) => ({
  org: one(organizations, { fields: [auditLog.orgId], references: [organizations.id] }),
  app: one(apps, { fields: [auditLog.appId], references: [apps.id] }),
  actor: one(users, { fields: [auditLog.actorUserId], references: [users.id] }),
}));
