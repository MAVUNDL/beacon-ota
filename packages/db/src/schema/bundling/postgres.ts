import { randomUUID } from "node:crypto";
import { relations } from "drizzle-orm";
import { boolean, doublePrecision, integer, jsonb, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import type { DeploymentEventTypeValue, PlatformValue, QaSessionStatusValue, ReleaseStatusValue, RolloutRuleTypeValue, UserRoleValue } from "../../enums.js";

/**
 * The **Bundling DB** — the actual OTA data: apps, channels, releases, devices, rollout rules,
 * deployment events, audit log. This is the database an operator connects/tests/activates via the
 * setup wizard or `beacon db connect` — see `../system/postgres.ts`'s doc comment for why it's
 * split out from Beacon's own auth/org data rather than one shared database.
 *
 * `orgId` (on `apps`) and every `*UserId` column below are **soft references** — plain `text`
 * columns storing an id from the System DB, with no `.references()`/FK constraint, because a real
 * foreign key can't span two separate physical database connections. Consistency across that
 * boundary is enforced in application code (the server validates a caller's `orgId` against their
 * session before ever touching a Bundling DB row scoped to it), not by the database itself — the
 * same tradeoff any system with a deliberately-split data plane makes. Drizzle's relational query
 * API (`db.query.apps.findMany({ with: {...} })`) likewise can only traverse relations within one
 * schema, so relations that used to reach into `organizations`/`users` (e.g. `apps.org`,
 * `releases.createdBy`) don't exist here anymore — routes fetch the System DB side separately and
 * merge in application code where that data is actually needed.
 */

export const apps = pgTable(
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
    autoRollbackCrashRateThreshold: doublePrecision("auto_rollback_crash_rate_threshold"),
    autoRollbackObservationWindowMs: integer("auto_rollback_observation_window_ms"),
    webhookUrl: text("webhook_url"),
    // The GitHub repo this app's releases are linked to, e.g. owner "facebook", repo "react-native"
    // — both null until an operator links one (packages/server/src/routes/integrations.ts). Which
    // GitHub account/token can actually read it lives in the System DB's `credentials` vault
    // (kind: "github"), not here; this is just "which repo", scoped per-app since one org can run
    // several apps against different repos.
    githubOwner: text("github_owner"),
    githubRepo: text("github_repo"),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [uniqueIndex("apps_org_slug_unique_idx").on(table.orgId, table.slug)],
);

export const appMembers = pgTable(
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
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [uniqueIndex("app_members_app_user_unique_idx").on(table.appId, table.userId)],
);

export const channels = pgTable(
  "channels",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => randomUUID()),
    appId: text("app_id")
      .notNull()
      .references(() => apps.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    requireApproval: boolean("require_approval").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [uniqueIndex("channels_app_name_unique_idx").on(table.appId, table.name)],
);

export const releases = pgTable(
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
    isMandatory: boolean("is_mandatory").notNull().default(false),
    rolloutPercentage: integer("rollout_percentage").notNull().default(0),
    status: text("status").notNull().default("active").$type<ReleaseStatusValue>(),
    description: text("description"),
    // Soft references to system DB `users.id` — see file doc comment.
    createdByUserId: text("created_by_user_id"),
    // The name of the `scope: "ci"` API key that created this release, if any — null for every
    // release created by a real dashboard/CLI session. `createdByUserId` alone can't distinguish
    // "a CI pipeline shipped this" from "the server itself did" (e.g. a crash-triggered
    // auto-rollback), since both leave it null — this is what the dashboard's release list/detail
    // actually renders instead of a bare "—". Also recorded (redundantly, deliberately) in the
    // audit log's `release.create` event metadata as a permanent historical snapshot independent
    // of whatever this column says later.
    ciKeyName: text("ci_key_name"),
    approvedByUserId: text("approved_by_user_id"),
    approvedAt: timestamp("approved_at", { withTimezone: true, mode: "date" }),
    promotedFromReleaseId: text("promoted_from_release_id"),
    rampFromPercentage: integer("ramp_from_percentage"),
    rampToPercentage: integer("ramp_to_percentage"),
    rampDurationMs: integer("ramp_duration_ms"),
    rampStartedAt: timestamp("ramp_started_at", { withTimezone: true, mode: "date" }),
    commitSha: text("commit_sha"),
    sourcePatch: text("source_patch"),
    // The whole project snapshot at this commit lives in blob storage (like the bundle itself),
    // NOT in this table — see releases.ts's `projectFilesStorageKey`. Keying it the same way as
    // the bundle keeps it dialect-agnostic for free: no per-database size limits to worry about.
    secretScanFindings: jsonb("secret_scan_findings").$type<{ kind: string; severity: "high" | "medium"; redacted: string }[]>(),
    scheduledActivationAt: timestamp("scheduled_activation_at", { withTimezone: true, mode: "date" }),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
      .notNull()
      .$defaultFn(() => new Date()),
    promotedAt: timestamp("promoted_at", { withTimezone: true, mode: "date" }),
  },
  (table) => [uniqueIndex("releases_channel_label_unique_idx").on(table.channelId, table.label)],
);

export const devices = pgTable(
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
    firstSeenAt: timestamp("first_seen_at", { withTimezone: true, mode: "date" })
      .notNull()
      .$defaultFn(() => new Date()),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true, mode: "date" })
      .notNull()
      .$defaultFn(() => new Date()),
    currentReleaseId: text("current_release_id"),
  },
  (table) => [uniqueIndex("devices_app_device_unique_idx").on(table.appId, table.deviceId)],
);

export const deploymentEvents = pgTable("deployment_events", {
  id: text("id")
    .primaryKey()
    .$defaultFn(() => randomUUID()),
  releaseId: text("release_id")
    .notNull()
    .references(() => releases.id, { onDelete: "cascade" }),
  deviceId: text("device_id").notNull(),
  eventType: text("event_type").notNull().$type<DeploymentEventTypeValue>(),
  metadata: jsonb("metadata").notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const rolloutRules = pgTable("rollout_rules", {
  id: text("id")
    .primaryKey()
    .$defaultFn(() => randomUUID()),
  releaseId: text("release_id")
    .notNull()
    .references(() => releases.id, { onDelete: "cascade" }),
  ruleType: text("rule_type").notNull().$type<RolloutRuleTypeValue>(),
  config: jsonb("config").notNull().default({}),
});

export const qaTestSessions = pgTable("qa_test_sessions", {
  id: text("id")
    .primaryKey()
    .$defaultFn(() => randomUUID()),
  releaseId: text("release_id")
    .notNull()
    .references(() => releases.id, { onDelete: "cascade" }),
  testerDeviceId: text("tester_device_id").notNull(),
  status: text("status").notNull().default("pending").$type<QaSessionStatusValue>(),
  feedback: text("feedback"),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const auditLog = pgTable("audit_log", {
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
  metadata: jsonb("metadata").notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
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
