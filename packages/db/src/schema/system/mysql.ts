import { randomUUID } from "node:crypto";
import { relations } from "drizzle-orm";
import { datetime, mysqlTable, text, uniqueIndex, varchar } from "drizzle-orm/mysql-core";
import type { ApiKeyScopeValue, CredentialKindValue, UserRoleValue } from "../../enums.js";

/** MySQL dialect of the System DB — see `postgres.ts` in this same folder for the full doc
 *  comment on why this database is split from the Bundling DB. `varchar(36)` (not `text`) on any
 *  id column that's indexed/a FK target — MySQL requires an explicit key length for indexed
 *  TEXT/BLOB columns. `datetime(..., { fsp: 3 })` — MySQL's `DATETIME` defaults to zero
 *  fractional-second precision, which broke ordering of same-second rows in real testing. */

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
    email: varchar("email", { length: 320 }).notNull(),
    name: text("name").notNull(),
    passwordHash: text("password_hash").notNull(),
    role: text("role").notNull().default("member").$type<UserRoleValue>(),
    createdAt: datetime("created_at", { mode: "date", fsp: 3 })
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => ({ emailUniqueIdx: uniqueIndex("users_email_unique_idx").on(table.email) }),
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
  // "device" or "ci" — see enums.ts's doc comment.
  scope: text("scope").notNull().default("device").$type<ApiKeyScopeValue>(),
  createdAt: datetime("created_at", { mode: "date", fsp: 3 })
    .notNull()
    .$defaultFn(() => new Date()),
  lastUsedAt: datetime("last_used_at", { mode: "date", fsp: 3 }),
  revokedAt: datetime("revoked_at", { mode: "date", fsp: 3 }),
});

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
