import { fileURLToPath } from "node:url";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

/**
 * Applies pending migrations against whichever database `BEACON_DB_DRIVER` selects (default
 * `postgres`, for backwards compatibility with every existing deployment) — mirrors `client.ts`'s
 * own driver switch exactly, since this needs to run migrations against the *same* database the
 * server will actually connect to. Each dialect keeps its own migration history in
 * `migrations/<driver>/` (see each `drizzle.<driver>.config.ts`) — they are genuinely different
 * migration chains, not the same SQL translated three ways, since `drizzle-kit generate` produces
 * dialect-native DDL from each `schema/*.ts` file.
 */

const driver = (process.env.BEACON_DB_DRIVER ?? "postgres").trim().toLowerCase();

// `new URL(...).pathname` leaves a leading "/" before the drive letter on Windows (e.g.
// "/C:/Users/...", which isn't a valid filesystem path there) — fileURLToPath handles this
// correctly on every platform.
function migrationsFolder(name: string): string {
  return fileURLToPath(new URL(`../migrations/${name}`, import.meta.url));
}

async function main() {
  if (driver === "postgres") {
    const { migrate } = await import("drizzle-orm/postgres-js/migrator");
    const { drizzle } = await import("drizzle-orm/postgres-js");
    const postgres = (await import("postgres")).default;

    const connectionString = process.env.DATABASE_URL ?? "postgres://beacon:beacon@localhost:5432/beacon";
    console.log(`Running postgres migrations against ${connectionString.replace(/:[^:@]+@/, ":****@")} ...`);
    const sql = postgres(connectionString, { max: 1 });
    await migrate(drizzle(sql), { migrationsFolder: migrationsFolder("postgres") });
    await sql.end();
  } else if (driver === "mysql") {
    const { migrate } = await import("drizzle-orm/mysql2/migrator");
    const { drizzle } = await import("drizzle-orm/mysql2");
    const mysql = (await import("mysql2/promise")).default;

    const uri = process.env.DATABASE_URL ?? "mysql://beacon:beacon@localhost:3306/beacon";
    console.log(`Running mysql migrations against ${uri.replace(/:[^:@]+@/, ":****@")} ...`);
    const connection = await mysql.createConnection(uri);
    await migrate(drizzle(connection), { migrationsFolder: migrationsFolder("mysql") });
    await connection.end();
  } else if (driver === "sqlite") {
    const { migrate } = await import("drizzle-orm/better-sqlite3/migrator");
    const { drizzle } = await import("drizzle-orm/better-sqlite3");
    const BetterSqlite3 = (await import("better-sqlite3")).default;

    const filePath = process.env.BEACON_SQLITE_PATH ?? "./.beacon-sqlite/beacon.db";
    if (filePath !== ":memory:") mkdirSync(dirname(filePath), { recursive: true });
    console.log(`Running sqlite migrations against ${filePath} ...`);
    const sqlite = new BetterSqlite3(filePath);
    migrate(drizzle(sqlite), { migrationsFolder: migrationsFolder("sqlite") });
    sqlite.close();
  } else {
    throw new Error(`Unknown BEACON_DB_DRIVER "${driver}" — expected "postgres", "mysql", or "sqlite".`);
  }
  console.log("Migrations complete.");
}

main().catch((err) => {
  console.error("Migration failed:", err);
  process.exit(1);
});
