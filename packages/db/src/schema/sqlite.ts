import { randomUUID } from "node:crypto";
import { relations } from "drizzle-orm";
import { integer, real, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import type {
  CredentialKindValue,
  DeploymentEventTypeValue,
  PlatformValue,
  QaSessionStatusValue,
  ReleaseStatusValue,
  RolloutRuleTypeValue,
  UserRoleValue,
} from "../enums.js";

/**
 * The SQLite dialect of Beacon's schema — structurally identical to `postgres.ts`/`mysql.ts`; see
 * that file's doc comment for the shared rationale. SQLite-specific wrinkles:
 *
 * - No native boolean type: `integer(_, { mode: "boolean" })` stores 0/1 but hands back a real JS
 *   `boolean` either side of a read/write, same as every other dialect here.
 * - No native JSON type: `text(_, { mode: "json" })` stores the `JSON.stringify`'d text but
 *   (de)serializes automatically, so application code still just gets/sets a plain JS value —
 *   functionally the same as Postgres's `jsonb` or MySQL's `json`, just implemented differently
 *   under the hood.
 * - No native timestamp type: `integer(_, { mode: "timestamp_ms" })` stores milliseconds since the
 *   epoch and hands back a real JS `Date`, same contract as the other two dialects' timestamp
 *   columns. Specifically `timestamp_ms`, not drizzle's plain `timestamp` mode (whole seconds) —
 *   found the hard way, via a real test failure: two audit-log rows written within the same
 *   second sorted unpredictably by `createdAt` under second-precision timestamps, since SQLite had
 *   genuinely lost the ability to tell which one happened first.
 * - No `VARCHAR(n)` length restriction on indexed columns the way MySQL requires (SQLite's type
 *   system is intentionally loose — a declared type is a hint, not an enforced constraint) — so,
 *   unlike `mysql.ts`, this file can stay on plain unbounded `text` everywhere, matching Postgres.
 * - Foreign keys are declared here exactly like the other two dialects, but SQLite requires a
 *   session-level `PRAGMA foreign_keys = ON` to actually *enforce* them (off by default, for
 *   historical backwards-compatibility reasons) — set once, at connection time, in `../client.ts`.
 */

export const organizations = sqliteTable("organizations", {
  id: text("id")
    .primaryKey()
    .$defaultFn(() => randomUUID()),
  name: text("name").notNull(),
  slug: text("slug").notNull().unique(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const users = sqliteTable(
  "users",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => randomUUID()),
    orgId: text("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    email: text("email").notNull(),
    name: text("name").notNull(),
    passwordHash: text("password_hash").notNull(),
    role: text("role").notNull().default("member").$type<UserRoleValue>(),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => ({ usersEmailUniqueIdx: uniqueIndex("users_email_unique_idx").on(table.email) }),
);

export const apiKeys = sqliteTable("api_keys", {
  id: text("id")
    .primaryKey()
    .$defaultFn(() => randomUUID()),
  orgId: text("org_id")
    .notNull()
    .references(() => organizations.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  keyPrefix: text("key_prefix").notNull(),
  keyHash: text("key_hash").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  lastUsedAt: integer("last_used_at", { mode: "timestamp_ms" }),
  revokedAt: integer("revoked_at", { mode: "timestamp_ms" }),
});

export const apps = sqliteTable(
  "apps",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => randomUUID()),
    orgId: text("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    slug: text("slug").notNull(),
    platform: text("platform").notNull().$type<PlatformValue>(),
    bundleId: text("bundle_id").notNull(),
    signingPublicKey: text("signing_public_key"),
    signingPrivateKeyEncrypted: text("signing_private_key_encrypted"),
    autoRollbackMinSampleSize: integer("auto_rollback_min_sample_size"),
    autoRollbackCrashRateThreshold: real("auto_rollback_crash_rate_threshold"),
    autoRollbackObservationWindowMs: integer("auto_rollback_observation_window_ms"),
    webhookUrl: text("webhook_url"),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => ({ appsOrgSlugUniqueIdx: uniqueIndex("apps_org_slug_unique_idx").on(table.orgId, table.slug) }),
);

export const appMembers = sqliteTable(
  "app_members",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => randomUUID()),
    appId: text("app_id")
      .notNull()
      .references(() => apps.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    role: text("role").notNull().default("member").$type<UserRoleValue>(),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => ({ appMembersAppUserUniqueIdx: uniqueIndex("app_members_app_user_unique_idx").on(table.appId, table.userId) }),
);

export const channels = sqliteTable(
  "channels",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => randomUUID()),
    appId: text("app_id")
      .notNull()
      .references(() => apps.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    requireApproval: integer("require_approval", { mode: "boolean" }).notNull().default(false),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => ({ channelsAppNameUniqueIdx: uniqueIndex("channels_app_name_unique_idx").on(table.appId, table.name) }),
);

export const releases = sqliteTable(
  "releases",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => randomUUID()),
    channelId: text("channel_id")
      .notNull()
      .references(() => channels.id, { onDelete: "cascade" }),
    label: integer("label").notNull(),
    targetAppVersion: text("target_app_version").notNull().default("*"),
    bundleUrl: text("bundle_url").notNull(),
    bundleHash: text("bundle_hash").notNull(),
    bundleSize: integer("bundle_size").notNull(),
    diffFromReleaseId: text("diff_from_release_id"),
    diffUrl: text("diff_url"),
    diffSize: integer("diff_size"),
    signature: text("signature"),
    isMandatory: integer("is_mandatory", { mode: "boolean" }).notNull().default(false),
    rolloutPercentage: integer("rollout_percentage").notNull().default(0),
    status: text("status").notNull().default("active").$type<ReleaseStatusValue>(),
    description: text("description"),
    createdByUserId: text("created_by_user_id").references(() => users.id, { onDelete: "set null" }),
    approvedByUserId: text("approved_by_user_id").references(() => users.id, { onDelete: "set null" }),
    approvedAt: integer("approved_at", { mode: "timestamp_ms" }),
    promotedFromReleaseId: text("promoted_from_release_id"),
    rampFromPercentage: integer("ramp_from_percentage"),
    rampToPercentage: integer("ramp_to_percentage"),
    rampDurationMs: integer("ramp_duration_ms"),
    rampStartedAt: integer("ramp_started_at", { mode: "timestamp_ms" }),
    commitSha: text("commit_sha"),
    sourcePatch: text("source_patch"),
    secretScanFindings: text("secret_scan_findings", { mode: "json" }).$type<
      { kind: string; severity: "high" | "medium"; redacted: string }[]
    >(),
    scheduledActivationAt: integer("scheduled_activation_at", { mode: "timestamp_ms" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
    promotedAt: integer("promoted_at", { mode: "timestamp_ms" }),
  },
  (table) => ({ releasesChannelLabelUniqueIdx: uniqueIndex("releases_channel_label_unique_idx").on(table.channelId, table.label) }),
);

export const devices = sqliteTable(
  "devices",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => randomUUID()),
    appId: text("app_id")
      .notNull()
      .references(() => apps.id, { onDelete: "cascade" }),
    deviceId: text("device_id").notNull(),
    platform: text("platform").notNull().$type<PlatformValue>(),
    appVersion: text("app_version").notNull(),
    osVersion: text("os_version"),
    firstSeenAt: integer("first_seen_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
    lastSeenAt: integer("last_seen_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
    currentReleaseId: text("current_release_id"),
  },
  (table) => ({ devicesAppDeviceUniqueIdx: uniqueIndex("devices_app_device_unique_idx").on(table.appId, table.deviceId) }),
);

export const deploymentEvents = sqliteTable("deployment_events", {
  id: text("id")
    .primaryKey()
    .$defaultFn(() => randomUUID()),
  releaseId: text("release_id")
    .notNull()
    .references(() => releases.id, { onDelete: "cascade" }),
  deviceId: text("device_id").notNull(),
  eventType: text("event_type").notNull().$type<DeploymentEventTypeValue>(),
  metadata: text("metadata", { mode: "json" }).notNull().default({}),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const rolloutRules = sqliteTable("rollout_rules", {
  id: text("id")
    .primaryKey()
    .$defaultFn(() => randomUUID()),
  releaseId: text("release_id")
    .notNull()
    .references(() => releases.id, { onDelete: "cascade" }),
  ruleType: text("rule_type").notNull().$type<RolloutRuleTypeValue>(),
  config: text("config", { mode: "json" }).notNull().default({}),
});

export const qaTestSessions = sqliteTable("qa_test_sessions", {
  id: text("id")
    .primaryKey()
    .$defaultFn(() => randomUUID()),
  releaseId: text("release_id")
    .notNull()
    .references(() => releases.id, { onDelete: "cascade" }),
  testerDeviceId: text("tester_device_id").notNull(),
  status: text("status").notNull().default("pending").$type<QaSessionStatusValue>(),
  feedback: text("feedback"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const auditLog = sqliteTable("audit_log", {
  id: text("id")
    .primaryKey()
    .$defaultFn(() => randomUUID()),
  orgId: text("org_id")
    .notNull()
    .references(() => organizations.id, { onDelete: "cascade" }),
  appId: text("app_id").references(() => apps.id, { onDelete: "set null" }),
  actorUserId: text("actor_user_id").references(() => users.id, { onDelete: "set null" }),
  action: text("action").notNull(),
  targetType: text("target_type").notNull(),
  targetId: text("target_id"),
  metadata: text("metadata", { mode: "json" }).notNull().default({}),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// A generic, encrypted-at-rest secret vault — see postgres.ts's doc comment on this same table for
// the full rationale (`kind`-discriminated, not database-specific; doesn't make the running
// server hot-swap its own connection).
export const credentials = sqliteTable("credentials", {
  id: text("id")
    .primaryKey()
    .$defaultFn(() => randomUUID()),
  orgId: text("org_id")
    .notNull()
    .references(() => organizations.id, { onDelete: "cascade" }),
  kind: text("kind").notNull().$type<CredentialKindValue>(),
  name: text("name").notNull(),
  driver: text("driver"),
  encryptedPayload: text("encrypted_payload").notNull(),
  createdByUserId: text("created_by_user_id").references(() => users.id, { onDelete: "set null" }),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// ---------------------------------------------------------------------------
// Relations — identical shape to postgres.ts/mysql.ts.
// ---------------------------------------------------------------------------

export const organizationsRelations = relations(organizations, ({ many }) => ({
  users: many(users),
  apiKeys: many(apiKeys),
  apps: many(apps),
}));

export const usersRelations = relations(users, ({ one }) => ({
  org: one(organizations, { fields: [users.orgId], references: [organizations.id] }),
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

export const rolloutRulesRelations = relations(rolloutRules, ({ one }) => ({
  release: one(releases, { fields: [rolloutRules.releaseId], references: [releases.id] }),
}));

export const qaTestSessionsRelations = relations(qaTestSessions, ({ one }) => ({
  release: one(releases, { fields: [qaTestSessions.releaseId], references: [releases.id] }),
}));

export const auditLogRelations = relations(auditLog, ({ one }) => ({
  org: one(organizations, { fields: [auditLog.orgId], references: [organizations.id] }),
  app: one(apps, { fields: [auditLog.appId], references: [apps.id] }),
  actor: one(users, { fields: [auditLog.actorUserId], references: [users.id] }),
}));

export const credentialsRelations = relations(credentials, ({ one }) => ({
  org: one(organizations, { fields: [credentials.orgId], references: [organizations.id] }),
  createdBy: one(users, { fields: [credentials.createdByUserId], references: [users.id] }),
}));

export const schema = {
  organizations,
  users,
  apiKeys,
  apps,
  appMembers,
  channels,
  releases,
  devices,
  deploymentEvents,
  rolloutRules,
  qaTestSessions,
  auditLog,
  credentials,
  organizationsRelations,
  usersRelations,
  appsRelations,
  appMembersRelations,
  channelsRelations,
  releasesRelations,
  devicesRelations,
  deploymentEventsRelations,
  rolloutRulesRelations,
  qaTestSessionsRelations,
  auditLogRelations,
  credentialsRelations,
};
