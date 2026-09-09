import { randomUUID } from "node:crypto";
import { relations } from "drizzle-orm";
import { boolean, datetime, double, int, json, mysqlTable, text, uniqueIndex, varchar } from "drizzle-orm/mysql-core";
import type { DeploymentEventTypeValue, PlatformValue, QaSessionStatusValue, ReleaseStatusValue, RolloutRuleTypeValue, UserRoleValue } from "../../enums.js";

/** MySQL dialect of the Bundling DB — see `postgres.ts` in this same folder for the full doc
 *  comment on why this database is split from the System DB, and on the soft (non-FK) `orgId`/
 *  `*UserId` columns. `varchar(36)` (not `text`) on any id column that's indexed/a FK target —
 *  MySQL requires an explicit key length for indexed TEXT/BLOB columns. `datetime(..., { fsp: 3
 *  })` — MySQL's `DATETIME` defaults to zero fractional-second precision, which broke ordering of
 *  same-second rows in real testing. */

export const apps = mysqlTable(
  "apps",
  {
    id: varchar("id", { length: 36 })
      .primaryKey()
      .$defaultFn(() => randomUUID()),
    // Soft reference to system DB `organizations.id` — see file doc comment.
    orgId: varchar("org_id", { length: 36 }).notNull(),
    name: text("name").notNull(),
    slug: varchar("slug", { length: 255 }).notNull(),
    platform: text("platform").notNull().$type<PlatformValue>(),
    bundleId: text("bundle_id").notNull(),
    signingPublicKey: text("signing_public_key"),
    signingPrivateKeyEncrypted: text("signing_private_key_encrypted"),
    autoRollbackMinSampleSize: int("auto_rollback_min_sample_size"),
    autoRollbackCrashRateThreshold: double("auto_rollback_crash_rate_threshold"),
    autoRollbackObservationWindowMs: int("auto_rollback_observation_window_ms"),
    webhookUrl: text("webhook_url"),
    // The GitHub repo this app's releases are linked to — see postgres.ts's doc comment.
    githubOwner: text("github_owner"),
    githubRepo: text("github_repo"),
    createdAt: datetime("created_at", { mode: "date", fsp: 3 })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => ({ orgSlugUniqueIdx: uniqueIndex("apps_org_slug_unique_idx").on(table.orgId, table.slug) }),
);

export const appMembers = mysqlTable(
  "app_members",
  {
    id: varchar("id", { length: 36 })
      .primaryKey()
      .$defaultFn(() => randomUUID()),
    appId: varchar("app_id", { length: 36 })
      .notNull()
      .references(() => apps.id, { onDelete: "cascade" }),
    // Soft reference to system DB `users.id` — see file doc comment.
    userId: varchar("user_id", { length: 36 }).notNull(),
    role: text("role").notNull().default("member").$type<UserRoleValue>(),
    createdAt: datetime("created_at", { mode: "date", fsp: 3 })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => ({ appUserUniqueIdx: uniqueIndex("app_members_app_user_unique_idx").on(table.appId, table.userId) }),
);

export const channels = mysqlTable(
  "channels",
  {
    id: varchar("id", { length: 36 })
      .primaryKey()
      .$defaultFn(() => randomUUID()),
    appId: varchar("app_id", { length: 36 })
      .notNull()
      .references(() => apps.id, { onDelete: "cascade" }),
    name: varchar("name", { length: 255 }).notNull(),
    requireApproval: boolean("require_approval").notNull().default(false),
    createdAt: datetime("created_at", { mode: "date", fsp: 3 })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => ({ appNameUniqueIdx: uniqueIndex("channels_app_name_unique_idx").on(table.appId, table.name) }),
);

export const releases = mysqlTable(
  "releases",
  {
    id: varchar("id", { length: 36 })
      .primaryKey()
      .$defaultFn(() => randomUUID()),
    channelId: varchar("channel_id", { length: 36 })
      .notNull()
      .references(() => channels.id, { onDelete: "cascade" }),
    label: int("label").notNull(),
    targetAppVersion: text("target_app_version").notNull().default("*"),
    bundleUrl: text("bundle_url").notNull(),
    bundleHash: text("bundle_hash").notNull(),
    bundleSize: int("bundle_size").notNull(),
    diffFromReleaseId: varchar("diff_from_release_id", { length: 36 }),
    diffUrl: text("diff_url"),
    diffSize: int("diff_size"),
    signature: text("signature"),
    isMandatory: boolean("is_mandatory").notNull().default(false),
    rolloutPercentage: int("rollout_percentage").notNull().default(0),
    status: text("status").notNull().default("active").$type<ReleaseStatusValue>(),
    description: text("description"),
    // Soft references to system DB `users.id` — see file doc comment.
    createdByUserId: varchar("created_by_user_id", { length: 36 }),
    // See schema/bundling/postgres.ts's doc comment — the name of the `scope: "ci"` API key that
    // created this release, if any.
    ciKeyName: text("ci_key_name"),
    approvedByUserId: varchar("approved_by_user_id", { length: 36 }),
    approvedAt: datetime("approved_at", { mode: "date", fsp: 3 }),
    promotedFromReleaseId: varchar("promoted_from_release_id", { length: 36 }),
    rampFromPercentage: int("ramp_from_percentage"),
    rampToPercentage: int("ramp_to_percentage"),
    rampDurationMs: int("ramp_duration_ms"),
    rampStartedAt: datetime("ramp_started_at", { mode: "date", fsp: 3 }),
    commitSha: text("commit_sha"),
    sourcePatch: text("source_patch"),
    secretScanFindings: json("secret_scan_findings").$type<{ kind: string; severity: "high" | "medium"; redacted: string }[]>(),
    scheduledActivationAt: datetime("scheduled_activation_at", { mode: "date", fsp: 3 }),
    createdAt: datetime("created_at", { mode: "date", fsp: 3 })
      .notNull()
      .$defaultFn(() => new Date()),
    promotedAt: datetime("promoted_at", { mode: "date", fsp: 3 }),
  },
  (table) => ({ channelLabelUniqueIdx: uniqueIndex("releases_channel_label_unique_idx").on(table.channelId, table.label) }),
);

export const devices = mysqlTable(
  "devices",
  {
    id: varchar("id", { length: 36 })
      .primaryKey()
      .$defaultFn(() => randomUUID()),
    appId: varchar("app_id", { length: 36 })
      .notNull()
      .references(() => apps.id, { onDelete: "cascade" }),
    deviceId: varchar("device_id", { length: 255 }).notNull(),
    platform: text("platform").notNull().$type<PlatformValue>(),
    appVersion: text("app_version").notNull(),
    osVersion: text("os_version"),
    firstSeenAt: datetime("first_seen_at", { mode: "date", fsp: 3 })
      .notNull()
      .$defaultFn(() => new Date()),
    lastSeenAt: datetime("last_seen_at", { mode: "date", fsp: 3 })
      .notNull()
      .$defaultFn(() => new Date()),
    currentReleaseId: varchar("current_release_id", { length: 36 }),
  },
  (table) => ({ appDeviceUniqueIdx: uniqueIndex("devices_app_device_unique_idx").on(table.appId, table.deviceId) }),
);

export const deploymentEvents = mysqlTable("deployment_events", {
  id: varchar("id", { length: 36 })
    .primaryKey()
    .$defaultFn(() => randomUUID()),
  releaseId: varchar("release_id", { length: 36 })
    .notNull()
    .references(() => releases.id, { onDelete: "cascade" }),
  deviceId: text("device_id").notNull(),
  eventType: text("event_type").notNull().$type<DeploymentEventTypeValue>(),
  metadata: json("metadata").notNull().default({}),
  createdAt: datetime("created_at", { mode: "date", fsp: 3 })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const rolloutRules = mysqlTable("rollout_rules", {
  id: varchar("id", { length: 36 })
    .primaryKey()
    .$defaultFn(() => randomUUID()),
  releaseId: varchar("release_id", { length: 36 })
    .notNull()
    .references(() => releases.id, { onDelete: "cascade" }),
  ruleType: text("rule_type").notNull().$type<RolloutRuleTypeValue>(),
  config: json("config").notNull().default({}),
});

export const qaTestSessions = mysqlTable("qa_test_sessions", {
  id: varchar("id", { length: 36 })
    .primaryKey()
    .$defaultFn(() => randomUUID()),
  releaseId: varchar("release_id", { length: 36 })
    .notNull()
    .references(() => releases.id, { onDelete: "cascade" }),
  testerDeviceId: text("tester_device_id").notNull(),
  status: text("status").notNull().default("pending").$type<QaSessionStatusValue>(),
  feedback: text("feedback"),
  createdAt: datetime("created_at", { mode: "date", fsp: 3 })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const auditLog = mysqlTable("audit_log", {
  id: varchar("id", { length: 36 })
    .primaryKey()
    .$defaultFn(() => randomUUID()),
  // Soft reference to system DB `organizations.id` — see file doc comment.
  orgId: varchar("org_id", { length: 36 }).notNull(),
  appId: varchar("app_id", { length: 36 }).references(() => apps.id, { onDelete: "set null" }),
  // Soft reference to system DB `users.id` — see file doc comment.
  actorUserId: varchar("actor_user_id", { length: 36 }),
  action: text("action").notNull(),
  targetType: text("target_type").notNull(),
  targetId: text("target_id"),
  metadata: json("metadata").notNull().default({}),
  createdAt: datetime("created_at", { mode: "date", fsp: 3 })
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
