import { randomUUID } from "node:crypto";
import { relations } from "drizzle-orm";
import { boolean, datetime, double, int, json, mysqlTable, text, uniqueIndex, varchar } from "drizzle-orm/mysql-core";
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
 * The MySQL dialect of Beacon's schema — structurally identical to `postgres.ts`/`sqlite.ts` (same
 * table/column/relation names); see that file's doc comment for the shared rationale (app-generated
 * UUIDs, enums-as-text, etc.) This file only exists to translate those same decisions into
 * MySQL-specific column builders. The real MySQL-specific wrinkles, beyond just different import
 * names:
 *
 * - `varchar(_, { length: 36 })` instead of a bare `text` for every id/foreign-key column, and for
 *   any other column that's part of a unique index (`slug`, `email`, `name` where uniquely
 *   constrained, `deviceId`). MySQL's InnoDB requires an explicit key length on any indexed
 *   TEXT/BLOB column — a plain `text().unique()` fails outright at migration time with "BLOB/TEXT
 *   column used in key specification without a key length". Postgres and SQLite have no such
 *   restriction, which is exactly why those two dialects can stay on unbounded `text` for the same
 *   columns — a real, unavoidable point of divergence between the three schemas, not an oversight.
 * - `datetime(_, { mode: "date", fsp: 3 })` instead of `timestamp`: MySQL's own `TIMESTAMP` type is a
 *   32-bit-seconds-since-epoch value that overflows in 2038 (the same historical Y2K38 limit as
 *   32-bit Unix time) — `DATETIME` has no such ceiling and is the correct choice for anything
 *   that isn't deliberately short-lived. No `withTimezone` option here (unlike Postgres): MySQL's
 *   temporal types are always timezone-naive: this app always writes and reads UTC. `fsp: 3`
 *   (fractional seconds precision, millisecond resolution) is required, not just nice to have —
 *   plain `DATETIME` defaults to zero sub-second precision, and a real test failure caught this:
 *   two rows written within the same second sorted unpredictably by `createdAt`, because MySQL
 *   had genuinely rounded both down to the same whole second (the SQLite dialect has the identical
 *   fix — `timestamp_ms` instead of `timestamp` mode — for the same underlying reason).
 * - `json(...)` (MySQL's native JSON column type, 5.7.8+ — effectively universal today) in place
 *   of Postgres's `jsonb` — same automatic (de)serialization to/from a plain JS value either way.
 */

export const organizations = mysqlTable("organizations", {
  id: varchar("id", { length: 36 })
    .primaryKey()
    .$defaultFn(() => randomUUID()),
  name: text("name").notNull(),
  slug: varchar("slug", { length: 255 }).notNull().unique(),
  createdAt: datetime("created_at", { mode: "date", fsp: 3 })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const users = mysqlTable(
  "users",
  {
    id: varchar("id", { length: 36 })
      .primaryKey()
      .$defaultFn(() => randomUUID()),
    orgId: varchar("org_id", { length: 36 })
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    email: varchar("email", { length: 255 }).notNull(),
    name: text("name").notNull(),
    passwordHash: text("password_hash").notNull(),
    role: text("role").notNull().default("member").$type<UserRoleValue>(),
    createdAt: datetime("created_at", { mode: "date", fsp: 3 })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => ({ usersEmailUniqueIdx: uniqueIndex("users_email_unique_idx").on(table.email) }),
);

export const apiKeys = mysqlTable("api_keys", {
  id: varchar("id", { length: 36 })
    .primaryKey()
    .$defaultFn(() => randomUUID()),
  orgId: varchar("org_id", { length: 36 })
    .notNull()
    .references(() => organizations.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  keyPrefix: text("key_prefix").notNull(),
  keyHash: text("key_hash").notNull(),
  createdAt: datetime("created_at", { mode: "date", fsp: 3 })
    .notNull()
    .$defaultFn(() => new Date()),
  lastUsedAt: datetime("last_used_at", { mode: "date", fsp: 3 }),
  revokedAt: datetime("revoked_at", { mode: "date", fsp: 3 }),
});

export const apps = mysqlTable(
  "apps",
  {
    id: varchar("id", { length: 36 })
      .primaryKey()
      .$defaultFn(() => randomUUID()),
    orgId: varchar("org_id", { length: 36 })
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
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
    createdAt: datetime("created_at", { mode: "date", fsp: 3 })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => ({ appsOrgSlugUniqueIdx: uniqueIndex("apps_org_slug_unique_idx").on(table.orgId, table.slug) }),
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
    userId: varchar("user_id", { length: 36 })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    role: text("role").notNull().default("member").$type<UserRoleValue>(),
    createdAt: datetime("created_at", { mode: "date", fsp: 3 })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => ({ appMembersAppUserUniqueIdx: uniqueIndex("app_members_app_user_unique_idx").on(table.appId, table.userId) }),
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
  (table) => ({ channelsAppNameUniqueIdx: uniqueIndex("channels_app_name_unique_idx").on(table.appId, table.name) }),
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
    createdByUserId: varchar("created_by_user_id", { length: 36 }).references(() => users.id, { onDelete: "set null" }),
    approvedByUserId: varchar("approved_by_user_id", { length: 36 }).references(() => users.id, { onDelete: "set null" }),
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
  (table) => ({ releasesChannelLabelUniqueIdx: uniqueIndex("releases_channel_label_unique_idx").on(table.channelId, table.label) }),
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
  (table) => ({ devicesAppDeviceUniqueIdx: uniqueIndex("devices_app_device_unique_idx").on(table.appId, table.deviceId) }),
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
  orgId: varchar("org_id", { length: 36 })
    .notNull()
    .references(() => organizations.id, { onDelete: "cascade" }),
  appId: varchar("app_id", { length: 36 }).references(() => apps.id, { onDelete: "set null" }),
  actorUserId: varchar("actor_user_id", { length: 36 }).references(() => users.id, { onDelete: "set null" }),
  action: text("action").notNull(),
  targetType: text("target_type").notNull(),
  targetId: varchar("target_id", { length: 36 }),
  metadata: json("metadata").notNull().default({}),
  createdAt: datetime("created_at", { mode: "date", fsp: 3 })
    .notNull()
    .$defaultFn(() => new Date()),
});

// A generic, encrypted-at-rest secret vault — see postgres.ts's doc comment on this same table for
// the full rationale (`kind`-discriminated, not database-specific; doesn't make the running
// server hot-swap its own connection).
export const credentials = mysqlTable("credentials", {
  id: varchar("id", { length: 36 })
    .primaryKey()
    .$defaultFn(() => randomUUID()),
  orgId: varchar("org_id", { length: 36 })
    .notNull()
    .references(() => organizations.id, { onDelete: "cascade" }),
  kind: text("kind").notNull().$type<CredentialKindValue>(),
  name: text("name").notNull(),
  driver: text("driver"),
  encryptedPayload: text("encrypted_payload").notNull(),
  createdByUserId: varchar("created_by_user_id", { length: 36 }).references(() => users.id, { onDelete: "set null" }),
  createdAt: datetime("created_at", { mode: "date", fsp: 3 })
    .notNull()
    .$defaultFn(() => new Date()),
  updatedAt: datetime("updated_at", { mode: "date", fsp: 3 })
    .notNull()
    .$defaultFn(() => new Date()),
});

// ---------------------------------------------------------------------------
// Relations — identical shape to postgres.ts/sqlite.ts.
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
