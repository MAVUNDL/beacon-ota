import { randomUUID } from "node:crypto";
import { relations } from "drizzle-orm";
import { boolean, doublePrecision, integer, jsonb, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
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
 * The Postgres dialect of Beacon's schema — one of three (`mysql.ts`, `sqlite.ts` are the others)
 * that must stay *structurally* identical: same table names, same column names, same relations.
 * `../client.ts` picks exactly one of the three at runtime based on `BEACON_DB_DRIVER` and treats
 * whichever one it picked as if it were this one (a deliberate, documented type cast — see that
 * file), so every route/lib file in the server only ever imports from `@beacon/db` and never
 * knows or cares which dialect is actually running underneath.
 *
 * See `../enums.ts` for why every "enum" column here is a plain `text` column with a `.$type<T>()`
 * annotation instead of a native `pgEnum` — this file used real Postgres enums before going
 * multi-dialect; kept as `text` even here, in the one dialect that *could* have a native enum, so
 * all three schemas share one mental model rather than Postgres being subtly different from the
 * other two.
 *
 * IDs are application-generated (`randomUUID()` via `$defaultFn`), not database-generated
 * (no more `.defaultRandom()`) — MySQL has no built-in UUID generator and, more importantly,
 * MySQL's Drizzle dialect doesn't support `.returning()` the way Postgres/SQLite do. Generating
 * the id in application code before the insert means every dialect already knows a new row's id
 * without needing the database to hand it back, so `db.insert(...).returning()` is never required
 * — see `client.ts`'s `newId()` helper, used by every route that inserts a row.
 */

export const organizations = pgTable("organizations", {
  id: text("id")
    .primaryKey()
    .$defaultFn(() => randomUUID()),
  name: text("name").notNull(),
  slug: text("slug").notNull().unique(),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const users = pgTable(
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
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [uniqueIndex("users_email_unique_idx").on(table.email)],
);

export const apiKeys = pgTable("api_keys", {
  id: text("id")
    .primaryKey()
    .$defaultFn(() => randomUUID()),
  orgId: text("org_id")
    .notNull()
    .references(() => organizations.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  keyPrefix: text("key_prefix").notNull(),
  keyHash: text("key_hash").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
    .notNull()
    .$defaultFn(() => new Date()),
  lastUsedAt: timestamp("last_used_at", { withTimezone: true, mode: "date" }),
  revokedAt: timestamp("revoked_at", { withTimezone: true, mode: "date" }),
});

export const apps = pgTable(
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
    autoRollbackCrashRateThreshold: doublePrecision("auto_rollback_crash_rate_threshold"),
    autoRollbackObservationWindowMs: integer("auto_rollback_observation_window_ms"),
    webhookUrl: text("webhook_url"),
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
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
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
    createdByUserId: text("created_by_user_id").references(() => users.id, { onDelete: "set null" }),
    approvedByUserId: text("approved_by_user_id").references(() => users.id, { onDelete: "set null" }),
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
  orgId: text("org_id")
    .notNull()
    .references(() => organizations.id, { onDelete: "cascade" }),
  appId: text("app_id").references(() => apps.id, { onDelete: "set null" }),
  actorUserId: text("actor_user_id").references(() => users.id, { onDelete: "set null" }),
  action: text("action").notNull(),
  targetType: text("target_type").notNull(),
  targetId: text("target_id"),
  metadata: jsonb("metadata").notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
    .notNull()
    .$defaultFn(() => new Date()),
});

/**
 * A generic, encrypted-at-rest secret vault — not a `db_connections` table. `kind` (see
 * `enums.ts`) discriminates what `encryptedPayload` actually holds; today that's only
 * `"database"` (a connection string, encrypted the same way `apps.signingPrivateKeyEncrypted`
 * already is — see `packages/server/src/lib/masterKey.ts`), but the whole point of this shape is
 * that the next integration (GitHub, Slack, whatever needs a stored token) is a new `kind` value
 * and a new payload shape, not a new table. `driver` is pulled out as its own plain column
 * (rather than left inside the encrypted payload) specifically so the dashboard can list and
 * filter saved connections by dialect without ever decrypting anything.
 *
 * Saving a row here does **not** make the running server start using it — which database this
 * process is actually connected to is decided once, at boot, by `BEACON_DB_DRIVER`/`DATABASE_URL`
 * (see `client.ts`'s doc comment for why a running server can't hot-swap its own connection pool
 * the way a settings-page toggle would imply). This table exists so a connection can be tested and
 * saved safely — and so a future integration has somewhere to put its own credentials — not to
 * fake a live database switch that isn't real.
 */
export const credentials = pgTable("credentials", {
  id: text("id")
    .primaryKey()
    .$defaultFn(() => randomUUID()),
  orgId: text("org_id")
    .notNull()
    .references(() => organizations.id, { onDelete: "cascade" }),
  kind: text("kind").notNull().$type<CredentialKindValue>(),
  name: text("name").notNull(),
  // Only meaningful for kind: "database" today (which dialect the encrypted connection string
  // targets) — null for any future kind that has no equivalent notion of a "driver".
  driver: text("driver"),
  encryptedPayload: text("encrypted_payload").notNull(),
  createdByUserId: text("created_by_user_id").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
    .notNull()
    .$defaultFn(() => new Date()),
  updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// ---------------------------------------------------------------------------
// Relations (used for drizzle's relational query API — db.query.apps.findMany({ with: {...} }))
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
