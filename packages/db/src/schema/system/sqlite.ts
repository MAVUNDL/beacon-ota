import { randomUUID } from "node:crypto";
import { relations } from "drizzle-orm";
import { integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import type { ApiKeyScopeValue, CredentialKindValue, UserRoleValue } from "../../enums.js";

/** SQLite dialect of the System DB — see `postgres.ts` in this same folder for the full doc
 *  comment on why this database is split from the Bundling DB. `integer(..., { mode:
 *  "timestamp_ms" })` (not plain `"timestamp"`) — SQLite's plain timestamp mode truncates to
 *  whole-second precision, which broke ordering of same-second rows in real testing. */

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
  (table) => ({ emailUniqueIdx: uniqueIndex("users_email_unique_idx").on(table.email) }),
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
  // "device" or "ci" — see enums.ts's doc comment.
  scope: text("scope").notNull().default("device").$type<ApiKeyScopeValue>(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  lastUsedAt: integer("last_used_at", { mode: "timestamp_ms" }),
  revokedAt: integer("revoked_at", { mode: "timestamp_ms" }),
});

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
