import { drizzle as drizzlePg, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { drizzle as drizzleMysql } from "drizzle-orm/mysql2";
import mysql from "mysql2/promise";
import { drizzle as drizzleSqlite } from "drizzle-orm/better-sqlite3";
import BetterSqlite3 from "better-sqlite3";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { sql as drizzleSql } from "drizzle-orm";

import * as pgSchemaModule from "./schema/bundling/postgres.js";
import * as mysqlSchemaModule from "./schema/bundling/mysql.js";
import * as sqliteSchemaModule from "./schema/bundling/sqlite.js";
import type { DbDriver } from "./systemClient.js";
import { readBootstrapConfig, writeBootstrapConfig, type BootstrapDbConfig } from "./bootstrap.js";
import { runMigrations } from "./migrate.js";
import { testCandidateConnection } from "./testConnection.js";

/**
 * The **Bundling DB** connection — the actual OTA data (apps, channels, releases, devices,
 * rollout data). Unlike the System DB (`systemClient.ts`, boot-time only forever), this one is
 * genuinely operator-configurable *at runtime*: a fresh install has no bundling data anywhere yet,
 * so there's nothing to lose by letting the setup wizard (or `beacon db connect` /
 * `beacon db activate`) test a connection, migrate it, and swap it in live — no restart, no
 * process supervisor needed. `db` and every table export below are **stable object identities
 * that forward to whichever connection is currently active** — every consumer only ever touches
 * *properties* on them (`db.insert(...)`, `apps.id`, `eq(apps.id, x)`), never the object itself,
 * so swapping what's underneath is invisible to every route file that imports them.
 *
 * Defaults to reusing the *System* DB's own connection string (`DATABASE_URL`/`BEACON_DB_DRIVER`)
 * when no `BEACON_BUNDLING_*` env var is set — this is what keeps an existing single-database
 * deployment (this repo's own dev environment included, and every deployment from before this
 * session's system/bundling split) working unchanged: one physical database, two schemas, two
 * connection pools, each only ever touching its own subset of tables. Pointing them at genuinely
 * separate databases is one env var away whenever an operator wants real separation.
 */

export type { DbDriver };

interface ConnectionState {
  driver: DbDriver;
  db: BundlingDatabase;
  close: () => Promise<void>;
  schema: typeof pgSchemaModule | typeof mysqlSchemaModule | typeof sqliteSchemaModule;
}

export type BundlingDatabase = PostgresJsDatabase<typeof pgSchemaModule.schema>;

function schemaModuleFor(driver: "postgres"): typeof pgSchemaModule;
function schemaModuleFor(driver: "mysql"): typeof mysqlSchemaModule;
function schemaModuleFor(driver: "sqlite"): typeof sqliteSchemaModule;
function schemaModuleFor(driver: DbDriver) {
  return driver === "mysql" ? mysqlSchemaModule : driver === "sqlite" ? sqliteSchemaModule : pgSchemaModule;
}

/** Builds one dialect's real connection + schema — no side effects on module-level state; the
 *  caller decides whether/when to make it "the" active connection. Shared by the initial boot
 *  path and by `activateDatabase()`. */
function buildConnection(config: BootstrapDbConfig): ConnectionState {
  if (config.driver === "postgres") {
    const schema = schemaModuleFor("postgres");
    const connectionString = config.connectionString ?? "postgres://beacon:beacon@localhost:5432/beacon";
    const queryClient = postgres(connectionString);
    return { driver: "postgres", db: drizzlePg(queryClient, { schema: schema.schema }), close: () => queryClient.end(), schema };
  }
  if (config.driver === "mysql") {
    const schema = schemaModuleFor("mysql");
    const uri = config.connectionString ?? "mysql://beacon:beacon@localhost:3306/beacon";
    const pool = mysql.createPool(uri);
    return {
      driver: "mysql",
      db: drizzleMysql(pool, { schema: schema.schema, mode: "default" }) as unknown as BundlingDatabase,
      close: () => pool.end(),
      schema,
    };
  }
  // sqlite — a real file by default (not `:memory:`), so a self-hosted instance's data survives a
  // restart the same way the other two drivers' data does.
  const schema = schemaModuleFor("sqlite");
  const filePath = config.sqlitePath ?? "./.beacon-sqlite/bundling.db";
  if (filePath !== ":memory:") mkdirSync(dirname(filePath), { recursive: true });
  const sqlite = new BetterSqlite3(filePath);
  sqlite.pragma("journal_mode = WAL");
  sqlite.pragma("foreign_keys = ON");
  return {
    driver: "sqlite",
    db: drizzleSqlite(sqlite, { schema: schema.schema }) as unknown as BundlingDatabase,
    close: async () => {
      sqlite.close();
    },
    schema,
  };
}

/** Falls back to the System DB's own env vars when no `BEACON_BUNDLING_*` override is set — see
 *  file doc comment for why. */
function resolveEnvConfig(): BootstrapDbConfig {
  const raw = (process.env.BEACON_BUNDLING_DB_DRIVER ?? process.env.BEACON_DB_DRIVER ?? "postgres").trim().toLowerCase();
  if (raw !== "postgres" && raw !== "mysql" && raw !== "sqlite") {
    throw new Error(`Unknown BEACON_BUNDLING_DB_DRIVER "${raw}" — expected "postgres", "mysql", or "sqlite".`);
  }
  const driver = raw as DbDriver;
  if (driver === "sqlite") {
    return { driver, sqlitePath: process.env.BEACON_BUNDLING_SQLITE_PATH ?? process.env.BEACON_SQLITE_PATH };
  }
  return { driver, connectionString: process.env.BEACON_BUNDLING_DATABASE_URL ?? process.env.DATABASE_URL };
}

let state: ConnectionState = buildConnection(readBootstrapConfig() ?? resolveEnvConfig());

// Whether this process has a *working, migrated* Bundling DB, not just "a connection object
// exists." `state` above always holds *something* from the moment this module loads — `configured`
// is the separate, honest flag `packages/server/src/index.ts` gates every bundling-dependent route
// behind (apps/releases/devices/... — never auth, which only needs the System DB).
let configured = false;

export function isBundlingConfigured(): boolean {
  return configured;
}

/** The real, live check: can this process actually query its Bundling DB, and has it been
 *  migrated? Checked once at server boot — not inferred from "an env var was set," since these
 *  env vars always have a default value (falling back to the System DB's own) and would otherwise
 *  make every fresh install look "configured" while actually pointing at an unmigrated database. */
export async function probeBundlingSchemaReady(): Promise<boolean> {
  try {
    // `.execute()` exists on the postgres-js/mysql2 dialects but NOT on drizzle's sqlite-core db
    // (it only has `.run()`/`.get()`/`.all()`/`.values()`, being a sync wrapper over
    // better-sqlite3) — found by actually running this against a real SQLite connection, not by
    // inspection; every other raw-SQL call site in this codebase has the same dialect split.
    if (state.driver === "sqlite") {
      (state.db as unknown as { all: (q: unknown) => unknown }).all(drizzleSql.raw("select 1 from apps limit 1"));
    } else {
      await state.db.execute(drizzleSql.raw("select 1 from apps limit 1"));
    }
    return true;
  } catch {
    return false;
  }
}

/** Marks the boot-time probe's result — called exactly once, by the server's startup sequence,
 *  right before it starts accepting connections. */
export function markBundlingBootProbeResult(ready: boolean): void {
  configured = ready;
}

export interface ActivateBundlingDatabaseInput {
  driver: DbDriver;
  connectionString?: string;
  sqlitePath?: string;
}

export type ActivateBundlingDatabaseResult = { ok: true } | { ok: false; reason: string };

/**
 * The one deliberate, admin-triggered operation that makes a candidate Bundling DB connection
 * real: test it live, run every pending migration against it, then swap the process's actual
 * connection over — no restart. Used by both the setup wizard (nothing was configured yet) and
 * "activate" on an already-saved credential (something was, and this changes it).
 */
export async function activateBundlingDatabase(input: ActivateBundlingDatabaseInput): Promise<ActivateBundlingDatabaseResult> {
  const config: BootstrapDbConfig =
    input.driver === "sqlite" ? { driver: "sqlite", sqlitePath: input.sqlitePath } : { driver: input.driver, connectionString: input.connectionString };

  const test = await testCandidateConnection(input.driver, input.driver === "sqlite" ? (input.sqlitePath ?? "./.beacon-sqlite/bundling.db") : (input.connectionString ?? ""));
  if (!test.ok) return { ok: false, reason: test.reason };

  try {
    await runMigrations("bundling", config);
  } catch (err) {
    return { ok: false, reason: `Connected, but migrations failed: ${err instanceof Error ? err.message : String(err)}` };
  }

  const previous = state;
  state = buildConnection(config);
  configured = true;
  writeBootstrapConfig(config);
  for (const resync of liveTableResyncs) resync();

  // Best-effort — closing the old pool must never undo an already-successful switch.
  previous.close().catch(() => {});

  return { ok: true };
}

export function getBundlingDriver(): DbDriver {
  return state.driver;
}

/** Wraps a getter for "the current real object" in one stable identity that forwards every
 *  property/method access to whatever that getter returns *at access time*. See file doc comment.
 *  Method values are rebound to the real object so internal `this` references stay correct. */
function liveView<T extends object>(getCurrent: () => T): T {
  return new Proxy({} as T, {
    get(_target, prop) {
      const real = getCurrent();
      const value = Reflect.get(real as object, prop, real);
      return typeof value === "function" ? value.bind(real) : value;
    },
    has(_target, prop) {
      return Reflect.has(getCurrent() as object, prop);
    },
  });
}

/**
 * Table exports need a stronger guarantee than `liveView`'s plain property forwarding: drizzle's
 * own `insert()`/`select()`/`eq()` internals do structural `is(table, PgTable)` checks that walk
 * `Object.getPrototypeOf(value).constructor`, which a bare `get`-trapping Proxy over a fixed `{}`
 * target would answer with `Object.prototype`, not the real dialect class — silently breaking
 * every query the moment a dialect switch (not just a connection-string switch) happens. Instead
 * of trapping property access, this keeps one real container object whose *contents* (including
 * its prototype, so `instanceof`/entity-kind checks stay correct) get replaced in place on every
 * activation — copying real drizzle column/table metadata onto it rather than proxying reads. */
function liveTable<T extends object>(getCurrent: () => T): T {
  const container = {} as T;
  const sync = () => {
    const real = getCurrent();
    for (const key of Reflect.ownKeys(container)) Reflect.deleteProperty(container, key);
    Object.setPrototypeOf(container, Object.getPrototypeOf(real));
    for (const key of Reflect.ownKeys(real)) {
      const descriptor = Object.getOwnPropertyDescriptor(real, key);
      if (descriptor) Object.defineProperty(container, key, descriptor);
    }
  };
  sync();
  liveTableResyncs.push(sync);
  return container;
}

const liveTableResyncs: Array<() => void> = [];

export const bundlingDb: BundlingDatabase = liveView(() => state.db);

/** Closes the currently-active Bundling DB connection. The long-running server process never
 *  calls this; a `vitest run` process does, in an `afterAll`, so open connections don't hang the
 *  process past its tests finishing. */
export async function closeBundlingDb(): Promise<void> {
  await state.close();
}

export const apps = liveTable(() => state.schema.schema.apps) as unknown as typeof pgSchemaModule.apps;
export const appMembers = liveTable(() => state.schema.schema.appMembers) as unknown as typeof pgSchemaModule.appMembers;
export const channels = liveTable(() => state.schema.schema.channels) as unknown as typeof pgSchemaModule.channels;
export const releases = liveTable(() => state.schema.schema.releases) as unknown as typeof pgSchemaModule.releases;
export const devices = liveTable(() => state.schema.schema.devices) as unknown as typeof pgSchemaModule.devices;
export const deploymentEvents = liveTable(() => state.schema.schema.deploymentEvents) as unknown as typeof pgSchemaModule.deploymentEvents;
export const rolloutRules = liveTable(() => state.schema.schema.rolloutRules) as unknown as typeof pgSchemaModule.rolloutRules;
export const qaTestSessions = liveTable(() => state.schema.schema.qaTestSessions) as unknown as typeof pgSchemaModule.qaTestSessions;
export const auditLog = liveTable(() => state.schema.schema.auditLog) as unknown as typeof pgSchemaModule.auditLog;
