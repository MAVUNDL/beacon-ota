import { fileURLToPath } from "node:url";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { DbDriver } from "./systemClient.js";
import type { BootstrapDbConfig } from "./bootstrap.js";

/**
 * Applies pending migrations against whichever database is targeted, for either database context
 * (`kind`: `"system"` or `"bundling"` — see `systemClient.ts`/`bundlingClient.ts`). Each
 * kind+dialect combination keeps its own independent migration history in
 * `migrations/<kind>/<driver>/` (see the six `drizzle.<kind>.<driver>.config.ts` files) — genuinely
 * different migration chains, not the same SQL translated six ways, since `drizzle-kit generate`
 * produces dialect-native DDL from each `schema/<kind>/<driver>.ts` file.
 *
 * Exported as `runMigrations()` so both this file's own CLI entrypoint (`pnpm --filter @beacon/db
 * run migrate:system` / `migrate:bundling`, driven by env vars) AND the setup wizard / "activate a
 * saved connection" flow (`bundlingClient.ts`'s `activateDatabase()`, driven by whatever the
 * operator just typed into a form) can run the exact same logic against an explicit target.
 */

export type MigrationKind = "system" | "bundling";

// `new URL(...).pathname` leaves a leading "/" before the drive letter on Windows (e.g.
// "/C:/Users/...", which isn't a valid filesystem path there) — fileURLToPath handles this
// correctly on every platform.
function migrationsFolder(kind: MigrationKind, driver: DbDriver): string {
  return fileURLToPath(new URL(`../migrations/${kind}/${driver}`, import.meta.url));
}

/**
 * Drizzle's migrator tracks "already applied" by comparing each migration file's generated-at
 * timestamp against the single newest timestamp recorded in one shared table (see each dialect's
 * own `dialect.js`'s `migrate()`: `order by created_at desc limit 1`, then `folderMillis >
 * lastDbMigration.created_at`) — there's no per-migration hash lookup, just "newer than the
 * newest thing I've ever seen." System and Bundling default to the *same physical database* in
 * dev (see systemClient.ts's doc comment), so without a kind-specific table name here, whichever
 * kind's migrations were generated most recently sets a watermark that can silently skip the
 * OTHER kind's not-yet-applied migrations forever, on a database that never actually got them —
 * found live: a fresh throwaway MySQL database correctly got every System table after `migrate
 * system` ran first, then `migrate bundling` silently created *nothing*, because System's newest
 * migration (this phase's `apiKeys.scope` column) has a later timestamp than every Bundling
 * migration on file. Giving each kind its own tracking table makes them genuinely independent
 * regardless of which physical database they happen to share, matching what this module's own
 * top-of-file doc comment already claimed was true.
 */
function migrationsTable(kind: MigrationKind): string {
  return `__drizzle_migrations_${kind}`;
}

export async function runMigrations(kind: MigrationKind, config: BootstrapDbConfig): Promise<void> {
  const driver: DbDriver = config.driver;

  if (driver === "postgres") {
    const { migrate } = await import("drizzle-orm/postgres-js/migrator");
    const { drizzle } = await import("drizzle-orm/postgres-js");
    const postgres = (await import("postgres")).default;

    const connectionString = config.connectionString ?? "postgres://beacon:beacon@localhost:5432/beacon";
    const sql = postgres(connectionString, { max: 1 });
    try {
      await migrate(drizzle(sql), {
        migrationsFolder: migrationsFolder(kind, driver),
        migrationsTable: migrationsTable(kind),
        migrationsSchema: `drizzle_${kind}`,
      });
    } finally {
      await sql.end();
    }
  } else if (driver === "mysql") {
    const { migrate } = await import("drizzle-orm/mysql2/migrator");
    const { drizzle } = await import("drizzle-orm/mysql2");
    const mysql = (await import("mysql2/promise")).default;

    const uri = config.connectionString ?? "mysql://beacon:beacon@localhost:3306/beacon";
    const connection = await mysql.createConnection(uri);
    try {
      await migrate(drizzle(connection), {
        migrationsFolder: migrationsFolder(kind, driver),
        migrationsTable: migrationsTable(kind),
      });
    } finally {
      await connection.end();
    }
  } else if (driver === "sqlite") {
    const { migrate } = await import("drizzle-orm/better-sqlite3/migrator");
    const { drizzle } = await import("drizzle-orm/better-sqlite3");
    const BetterSqlite3 = (await import("better-sqlite3")).default;

    const filePath = config.sqlitePath ?? "./.beacon-sqlite/beacon.db";
    if (filePath !== ":memory:") mkdirSync(dirname(filePath), { recursive: true });
    const sqlite = new BetterSqlite3(filePath);
    try {
      migrate(drizzle(sqlite), {
        migrationsFolder: migrationsFolder(kind, driver),
        migrationsTable: migrationsTable(kind),
      });
    } finally {
      sqlite.close();
    }
  } else {
    throw new Error(`Unknown driver "${driver}" — expected "postgres", "mysql", or "sqlite".`);
  }
}

async function main() {
  const kind = (process.argv[2] ?? "").trim() as MigrationKind;
  if (kind !== "system" && kind !== "bundling") {
    throw new Error('Usage: tsx src/migrate.ts <system|bundling> — e.g. `pnpm --filter @beacon/db run migrate:system`');
  }
  const driver = (process.env.BEACON_DB_DRIVER ?? "postgres").trim().toLowerCase() as DbDriver;
  const bundlingDriver = (process.env.BEACON_BUNDLING_DB_DRIVER ?? driver).trim().toLowerCase() as DbDriver;
  const effectiveDriver = kind === "system" ? driver : bundlingDriver;

  const config: BootstrapDbConfig =
    effectiveDriver === "sqlite"
      ? { driver: effectiveDriver, sqlitePath: kind === "system" ? process.env.BEACON_SQLITE_PATH : (process.env.BEACON_BUNDLING_SQLITE_PATH ?? process.env.BEACON_SQLITE_PATH) }
      : {
          driver: effectiveDriver,
          connectionString: kind === "system" ? process.env.DATABASE_URL : (process.env.BEACON_BUNDLING_DATABASE_URL ?? process.env.DATABASE_URL),
        };

  const target =
    effectiveDriver === "sqlite" ? (config.sqlitePath ?? "./.beacon-sqlite/beacon.db") : (config.connectionString ?? "(default)").replace(/:[^:@]+@/, ":****@");
  console.log(`Running ${kind} ${effectiveDriver} migrations against ${target} ...`);
  await runMigrations(kind, config);
  console.log("Migrations complete.");
}

const isMainModule = process.argv[1] != null && fileURLToPath(import.meta.url) === process.argv[1];
if (isMainModule) {
  main().catch((err) => {
    console.error("Migration failed:", err);
    process.exit(1);
  });
}
