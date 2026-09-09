import { drizzle as drizzlePg, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { drizzle as drizzleMysql } from "drizzle-orm/mysql2";
import mysql from "mysql2/promise";
import { drizzle as drizzleSqlite } from "drizzle-orm/better-sqlite3";
import BetterSqlite3 from "better-sqlite3";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

import * as pgSchemaModule from "./schema/system/postgres.js";
import * as mysqlSchemaModule from "./schema/system/mysql.js";
import * as sqliteSchemaModule from "./schema/system/sqlite.js";

/**
 * The **System DB** connection — Beacon's own control plane (organizations, users, api keys, the
 * credential vault). Boot-time only, exactly like every Beacon database connection before this
 * session's "two databases" split: an operator sets `BEACON_DB_DRIVER`/`DATABASE_URL` (same names
 * as always — this is what any existing deployment already has set, so nothing here needs to
 * change for it to keep working) and restarts to change it. No hot-swap, no setup wizard, no
 * live-view proxying — none of that machinery is needed here, because nothing about *this*
 * database changes while the server is running. That complexity belongs entirely to
 * `bundlingClient.ts`, which really does need to be operator-configurable at runtime (the
 * database an operator "connects" from the dashboard is always the Bundling DB, never this one).
 *
 * Defaults to the *same* connection string as the Bundling DB's own defaults so a zero-config dev
 * setup (this repo's own dev environment included) keeps working against one physical database
 * serving both roles — see `bundlingClient.ts`'s doc comment. Pointing them at genuinely separate
 * databases is one env var away (`BEACON_BUNDLING_DATABASE_URL`) whenever an operator wants that.
 */

export type DbDriver = "postgres" | "mysql" | "sqlite";

function resolveDriver(): DbDriver {
  const raw = (process.env.BEACON_DB_DRIVER ?? "postgres").trim().toLowerCase();
  if (raw === "postgres" || raw === "mysql" || raw === "sqlite") return raw;
  throw new Error(`Unknown BEACON_DB_DRIVER "${raw}" — expected "postgres", "mysql", or "sqlite".`);
}

const driver = resolveDriver();

export function getSystemDriver(): DbDriver {
  return driver;
}

export type SystemDatabase = PostgresJsDatabase<typeof pgSchemaModule.schema>;

let db: SystemDatabase;
let closeFn: () => Promise<void>;

if (driver === "postgres") {
  const connectionString = process.env.DATABASE_URL ?? "postgres://beacon:beacon@localhost:5432/beacon";
  const queryClient = postgres(connectionString);
  db = drizzlePg(queryClient, { schema: pgSchemaModule.schema });
  closeFn = () => queryClient.end();
} else if (driver === "mysql") {
  const uri = process.env.DATABASE_URL ?? "mysql://beacon:beacon@localhost:3306/beacon";
  const pool = mysql.createPool(uri);
  db = drizzleMysql(pool, { schema: mysqlSchemaModule.schema, mode: "default" }) as unknown as SystemDatabase;
  closeFn = async () => {
    await pool.end();
  };
} else {
  const filePath = process.env.BEACON_SQLITE_PATH ?? "./.beacon-sqlite/beacon.db";
  if (filePath !== ":memory:") mkdirSync(dirname(filePath), { recursive: true });
  const sqlite = new BetterSqlite3(filePath);
  sqlite.pragma("journal_mode = WAL");
  sqlite.pragma("foreign_keys = ON");
  db = drizzleSqlite(sqlite, { schema: sqliteSchemaModule.schema }) as unknown as SystemDatabase;
  closeFn = async () => {
    sqlite.close();
  };
}

export { db as systemDb };

export async function closeSystemDb(): Promise<void> {
  await closeFn();
}

const activeSchema = driver === "mysql" ? mysqlSchemaModule.schema : driver === "sqlite" ? sqliteSchemaModule.schema : pgSchemaModule.schema;

export const organizations = activeSchema.organizations as unknown as typeof pgSchemaModule.organizations;
export const users = activeSchema.users as unknown as typeof pgSchemaModule.users;
export const apiKeys = activeSchema.apiKeys as unknown as typeof pgSchemaModule.apiKeys;
export const credentials = activeSchema.credentials as unknown as typeof pgSchemaModule.credentials;
