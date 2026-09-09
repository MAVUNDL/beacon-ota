import { drizzle as drizzlePg, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { drizzle as drizzleMysql } from "drizzle-orm/mysql2";
import mysql from "mysql2/promise";
import { drizzle as drizzleSqlite } from "drizzle-orm/better-sqlite3";
import BetterSqlite3 from "better-sqlite3";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

import * as pgSchemaModule from "./schema/postgres.js";
import * as mysqlSchemaModule from "./schema/mysql.js";
import * as sqliteSchemaModule from "./schema/sqlite.js";

/**
 * Beacon is no longer fixed to Postgres. `BEACON_DB_DRIVER` (`postgres` | `mysql` | `sqlite`,
 * default `postgres` for backwards compatibility with every existing deployment) picks which of
 * the three dialect schemas in `./schema/` actually runs — configurable via `beacon db configure`
 * (CLI) or the dashboard's database settings page, exactly the same "pick a provider, paste a
 * connection string" shape as `packages/providers`' storage backends already have. This is what
 * decouples "run the Beacon server" from "run Postgres specifically": self-hosting Beacon no
 * longer requires standing up a database you didn't already have, or prevents pointing it at a
 * database you already run for something else.
 *
 * The three schema files (`schema/postgres.ts`, `schema/mysql.ts`, `schema/sqlite.ts`) are
 * structurally identical by construction — same table names, same column names, same relations —
 * which is what makes the type unification below sound. Every route/lib file elsewhere in the
 * server only ever imports table objects and `db` from `@beacon/db` directly (never from a
 * specific dialect's schema file), and treats them as the canonical, Postgres-shaped types
 * declared here — TypeScript can't verify that the MySQL/SQLite schema objects are *actually*
 * structurally identical to the Postgres one across three genuinely different Drizzle dialect
 * APIs, so the casts below are a deliberate, documented trust boundary, not an oversight. Keeping
 * that guarantee true is entirely on whoever edits the schema files: change a column in one, change
 * it in the other two, in the same PR.
 */

export type DbDriver = "postgres" | "mysql" | "sqlite";

function resolveDriver(): DbDriver {
  const raw = (process.env.BEACON_DB_DRIVER ?? "postgres").trim().toLowerCase();
  if (raw === "postgres" || raw === "mysql" || raw === "sqlite") return raw;
  throw new Error(`Unknown BEACON_DB_DRIVER "${raw}" — expected "postgres", "mysql", or "sqlite".`);
}

const driver = resolveDriver();

/** Which dialect is actually running — read by `./portable.ts`'s cross-dialect query helpers,
 *  which need to branch on this (MySQL has no `RETURNING` clause; the other two do), and by
 *  anything (CLI, dashboard settings) that wants to report the active configuration back. */
export function getDriver(): DbDriver {
  return driver;
}

// The canonical schema/type every route/lib file actually imports — see the file-level doc
// comment above for why Postgres was picked as "the" reference dialect (arbitrary: it was first)
// and why the cast at the bottom of this file is sound despite TypeScript not being able to prove
// it across dialects on its own.
export type Database = PostgresJsDatabase<typeof pgSchemaModule.schema>;

let db: Database;
let closeFn: () => Promise<void>;

if (driver === "postgres") {
  const connectionString = process.env.DATABASE_URL ?? "postgres://beacon:beacon@localhost:5432/beacon";
  // A single shared connection pool for the process (server + CLI + migration scripts).
  const queryClient = postgres(connectionString);
  db = drizzlePg(queryClient, { schema: pgSchemaModule.schema });
  closeFn = () => queryClient.end();
} else if (driver === "mysql") {
  const uri = process.env.DATABASE_URL ?? "mysql://beacon:beacon@localhost:3306/beacon";
  const pool = mysql.createPool(uri);
  db = drizzleMysql(pool, { schema: mysqlSchemaModule.schema, mode: "default" }) as unknown as Database;
  closeFn = async () => {
    await pool.end();
  };
} else {
  // A real file by default (not `:memory:`) — a self-hosted Beacon instance needs its data to
  // survive a restart the same way the other two drivers' data does. `BEACON_SQLITE_PATH` is the
  // dedicated override (kept separate from `DATABASE_URL`, which for this driver would otherwise
  // ambiguously double as both "a file path" and "a connection string" depending on dialect).
  const filePath = process.env.BEACON_SQLITE_PATH ?? "./.beacon-sqlite/beacon.db";
  if (filePath !== ":memory:") mkdirSync(dirname(filePath), { recursive: true });
  const sqlite = new BetterSqlite3(filePath);
  sqlite.pragma("journal_mode = WAL");
  // Off by default in SQLite for historical backwards-compatibility reasons — every `.references()`
  // in schema/sqlite.ts is silently unenforced without this.
  sqlite.pragma("foreign_keys = ON");
  db = drizzleSqlite(sqlite, { schema: sqliteSchemaModule.schema }) as unknown as Database;
  closeFn = async () => {
    sqlite.close();
  };
}

export { db };

/**
 * Closes the shared connection (a pool for postgres/mysql, the file handle for sqlite). The
 * long-running server process never calls this (it's meant to live for the process's whole
 * lifetime), but a `vitest run` process does need to — an open connection is a real Node
 * event-loop handle, and without closing it a test suite that imports anything touching `db`
 * hangs after its tests finish instead of exiting. Call once, in an `afterAll`.
 */
export async function closeDb(): Promise<void> {
  await closeFn();
}

// Re-exported so route files can keep doing `import { db, releases, apps, ... } from "@beacon/db"`
// and use them with `db.insert(releases)...` etc. regardless of which dialect is actually active —
// they're the *active* dialect's real table objects underneath (so drizzle's own runtime table
// identity checks still line up with whichever `db` instance is live), cast to their
// Postgres-shaped types purely so every other file in the app has one stable set of types to
// write against.
const activeSchema = driver === "mysql" ? mysqlSchemaModule.schema : driver === "sqlite" ? sqliteSchemaModule.schema : pgSchemaModule.schema;

export const organizations = activeSchema.organizations as unknown as typeof pgSchemaModule.organizations;
export const users = activeSchema.users as unknown as typeof pgSchemaModule.users;
export const apiKeys = activeSchema.apiKeys as unknown as typeof pgSchemaModule.apiKeys;
export const apps = activeSchema.apps as unknown as typeof pgSchemaModule.apps;
export const appMembers = activeSchema.appMembers as unknown as typeof pgSchemaModule.appMembers;
export const channels = activeSchema.channels as unknown as typeof pgSchemaModule.channels;
export const releases = activeSchema.releases as unknown as typeof pgSchemaModule.releases;
export const devices = activeSchema.devices as unknown as typeof pgSchemaModule.devices;
export const deploymentEvents = activeSchema.deploymentEvents as unknown as typeof pgSchemaModule.deploymentEvents;
export const rolloutRules = activeSchema.rolloutRules as unknown as typeof pgSchemaModule.rolloutRules;
export const qaTestSessions = activeSchema.qaTestSessions as unknown as typeof pgSchemaModule.qaTestSessions;
export const auditLog = activeSchema.auditLog as unknown as typeof pgSchemaModule.auditLog;
export const credentials = activeSchema.credentials as unknown as typeof pgSchemaModule.credentials;
