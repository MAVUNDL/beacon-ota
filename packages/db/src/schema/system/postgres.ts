import { randomUUID } from "node:crypto";
import { relations } from "drizzle-orm";
import { pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import type { ApiKeyScopeValue, CredentialKindValue, UserRoleValue } from "../../enums.js";

/**
 * The **System DB** — Beacon's own control plane: who can log in, what orgs exist, API keys, and
 * the credential vault. Deliberately small and deliberately separate from the **Bundling DB**
 * (`../bundling/postgres.ts` — apps, releases, devices, rollout data). This split exists because
 * an operator connecting "their database" for OTA release data should never be handed anything
 * that touches auth or org membership — those are two different jobs with two different trust
 * boundaries, and conflating them into one shared database was the wrong shape (see the session
 * history: the earlier single-schema design needed a live, in-process hot-swap of the *entire*
 * server's connection just to let an operator plug in a release-data database, including sessions
 * that would go stale mid-request — solving a problem this split makes not exist in the first
 * place, since nothing about *this* database needs to change while the server is running).
 *
 * `organizations`/`users`/`apiKeys`/`credentials` are configured once at deploy time, exactly like
 * every other boot-time database connection in this codebase — see `../../systemClient.ts`. The
 * Bundling DB, by contrast, genuinely is operator/tenant-configurable at runtime (setup wizard,
 * "activate a saved connection") because nothing here depends on it.
 *
 * Postgres is one of three dialects (`mysql.ts`, `sqlite.ts` are the others) that must stay
 * *structurally* identical — same table/column names — for the same reasons documented in the old
 * unified `schema/postgres.ts` this file was split out of.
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
  // "device" (the RN SDK's check-for-update/report-status) or "ci" (a pipeline's non-interactive
  // `beacon deploy`) — see enums.ts's doc comment. Defaults to "device" so every key created
  // before this column existed keeps its original, already-correct meaning.
  scope: text("scope").notNull().default("device").$type<ApiKeyScopeValue>(),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "date" })
    .notNull()
    .$defaultFn(() => new Date()),
  lastUsedAt: timestamp("last_used_at", { withTimezone: true, mode: "date" }),
  revokedAt: timestamp("revoked_at", { withTimezone: true, mode: "date" }),
});

/**
 * A generic, encrypted-at-rest secret vault — not a `db_connections` table. `kind` (see
 * `../../enums.ts`) discriminates what `encryptedPayload` actually holds; today that's only
 * `"database"` (a Bundling DB connection string), but the whole point of this shape is that the
 * next integration (GitHub, Slack, a CI provider) is a new `kind` value and a new payload shape,
 * not a new table. `driver` is pulled out as its own plain column (rather than left inside the
 * encrypted payload) specifically so the dashboard can list and filter saved connections by
 * dialect without ever decrypting anything. Lives in the System DB, not the Bundling DB, because
 * it's Beacon's own operational secret store, not release data.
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

export const organizationsRelations = relations(organizations, ({ many }) => ({
  users: many(users),
  apiKeys: many(apiKeys),
  credentials: many(credentials),
}));

export const usersRelations = relations(users, ({ one }) => ({
  org: one(organizations, { fields: [users.orgId], references: [organizations.id] }),
}));

export const apiKeysRelations = relations(apiKeys, ({ one }) => ({
  org: one(organizations, { fields: [apiKeys.orgId], references: [organizations.id] }),
}));

export const credentialsRelations = relations(credentials, ({ one }) => ({
  org: one(organizations, { fields: [credentials.orgId], references: [organizations.id] }),
  createdBy: one(users, { fields: [credentials.createdByUserId], references: [users.id] }),
}));

export const schema = {
  organizations,
  users,
  apiKeys,
  credentials,
  organizationsRelations,
  usersRelations,
  apiKeysRelations,
  credentialsRelations,
};
