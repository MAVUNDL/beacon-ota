import { randomUUID } from "node:crypto";
import { relations } from "drizzle-orm";
import { integer, real, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import type { DeploymentEventTypeValue, PlatformValue, QaSessionStatusValue, ReleaseStatusValue, RolloutRuleTypeValue, UserRoleValue } from "../../enums.js";

/** SQLite dialect of the Bundling DB — see `postgres.ts` in this same folder for the full doc
 *  comment on why this database is split from the System DB, and on the soft (non-FK) `orgId`/
 *  `*UserId` columns. `integer(..., { mode: "timestamp_ms" })` (not plain `"timestamp"`) —
 *  SQLite's plain timestamp mode truncates to whole-second precision, which broke ordering of
 *  same-second rows in real testing. */

export const apps = sqliteTable(
  "apps",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => randomUUID()),
    // Soft reference to system DB `organizations.id` — see file doc comment.
    orgId: text("org_id").notNull(),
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
    // The GitHub repo this app's releases are linked to — see postgres.ts's doc comment.
    githubOwner: text("github_owner"),
    githubRepo: text("github_repo"),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => ({ orgSlugUniqueIdx: uniqueIndex("apps_org_slug_unique_idx").on(table.orgId, table.slug) }),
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
    // Soft reference to system DB `users.id` — see file doc comment.
    userId: text("user_id").notNull(),
    role: text("role").notNull().default("member").$type<UserRoleValue>(),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => ({ appUserUniqueIdx: uniqueIndex("app_members_app_user_unique_idx").on(table.appId, table.userId) }),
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
  (table) => ({ appNameUniqueIdx: uniqueIndex("channels_app_name_unique_idx").on(table.appId, table.name) }),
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
    // Soft references to system DB `users.id` — see file doc comment.
    createdByUserId: text("created_by_user_id"),
    // See schema/bundling/postgres.ts's doc comment — the name of the `scope: "ci"` API key that
    // created this release, if any.
    ciKeyName: text("ci_key_name"),
    approvedByUserId: text("approved_by_user_id"),
    approvedAt: integer("approved_at", { mode: "timestamp_ms" }),
    promotedFromReleaseId: text("promoted_from_release_id"),
    rampFromPercentage: integer("ramp_from_percentage"),
    rampToPercentage: integer("ramp_to_percentage"),
    rampDurationMs: integer("ramp_duration_ms"),
    rampStartedAt: integer("ramp_started_at", { mode: "timestamp_ms" }),
    commitSha: text("commit_sha"),
    sourcePatch: text("source_patch"),
    secretScanFindings: text("secret_scan_findings", { mode: "json" }).$type<{ kind: string; severity: "high" | "medium"; redacted: string }[]>(),
    scheduledActivationAt: integer("scheduled_activation_at", { mode: "timestamp_ms" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" })
      .notNull()
      .$defaultFn(() => new Date()),
    promotedAt: integer("promoted_at", { mode: "timestamp_ms" }),
  },
  (table) => ({ channelLabelUniqueIdx: uniqueIndex("releases_channel_label_unique_idx").on(table.channelId, table.label) }),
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
  (table) => ({ appDeviceUniqueIdx: uniqueIndex("devices_app_device_unique_idx").on(table.appId, table.deviceId) }),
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
  // Soft reference to system DB `organizations.id` — see file doc comment.
  orgId: text("org_id").notNull(),
  appId: text("app_id").references(() => apps.id, { onDelete: "set null" }),
  // Soft reference to system DB `users.id` — see file doc comment.
  actorUserId: text("actor_user_id"),
  action: text("action").notNull(),
  targetType: text("target_type").notNull(),
  targetId: text("target_id"),
  metadata: text("metadata", { mode: "json" }).notNull().default({}),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const appsRelations = relations(apps, ({ many }) => ({
  channels: many(channels),
  devices: many(devices),
  members: many(appMembers),
}));

export const appMembersRelations = relations(appMembers, ({ one }) => ({
  app: one(apps, { fields: [appMembers.appId], references: [apps.id] }),
}));

export const channelsRelations = relations(channels, ({ one, many }) => ({
  app: one(apps, { fields: [channels.appId], references: [apps.id] }),
  releases: many(releases),
}));

export const releasesRelations = relations(releases, ({ one, many }) => ({
  channel: one(channels, { fields: [releases.channelId], references: [channels.id] }),
  diffFrom: one(releases, { fields: [releases.diffFromReleaseId], references: [releases.id] }),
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
  app: one(apps, { fields: [auditLog.appId], references: [apps.id] }),
}));

export const schema = {
  apps,
  appMembers,
  channels,
  releases,
  devices,
  deploymentEvents,
  rolloutRules,
  qaTestSessions,
  auditLog,
  appsRelations,
  appMembersRelations,
  channelsRelations,
  releasesRelations,
  devicesRelations,
  deploymentEventsRelations,
  rolloutRulesRelations,
  qaTestSessionsRelations,
  auditLogRelations,
};
