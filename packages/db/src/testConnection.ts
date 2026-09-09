import { fileURLToPath } from "node:url";

/**
 * The operator-facing "does this actually work" check for a candidate database connection —
 * catches a typo'd connection string, wrong credentials, or an unreachable host *before* you
 * commit to it in production, using the exact same driver code `client.ts` uses at real server
 * boot (not a separate, simpler check that could pass while the real thing fails).
 *
 * Exported for two callers:
 * - `pnpm --filter @beacon/db run test-connection` (this file's own `main()` below, reading
 *   `BEACON_DB_DRIVER`/`DATABASE_URL`/`BEACON_SQLITE_PATH` from the environment) — the operator
 *   testing what they're about to put in `.env` before restarting the server with it.
 * - The dashboard's "Connect Database" form (`POST /credentials/database/test`, in
 *   `packages/server/src/routes/credentials.ts`) — a live connection attempt to whatever the
 *   operator just typed into the form, before it's saved to the credential store at all.
 *
 * Every connection made here is deliberately short-lived and closed immediately after — this
 * never becomes the server's own long-lived connection pool (see `client.ts`'s doc comment for
 * why a running server can't hot-swap that pool the way a settings-page toggle would imply).
 */
export type DbDriverCandidate = "postgres" | "mysql" | "sqlite";

export type TestConnectionResult = { ok: true; message: string } | { ok: false; reason: string };

export async function testCandidateConnection(driver: DbDriverCandidate, connectionString: string): Promise<TestConnectionResult> {
  try {
    if (driver === "postgres") {
      const postgres = (await import("postgres")).default;
      const sql = postgres(connectionString, { max: 1, connect_timeout: 10 });
      const [{ version }] = await sql`SELECT version()`;
      await sql.end();
      return { ok: true, message: `Connected. ${version}` };
    }
    if (driver === "mysql") {
      const mysql = (await import("mysql2/promise")).default;
      const connection = await mysql.createConnection({ uri: connectionString, connectTimeout: 10_000 });
      const [rows] = await connection.query("SELECT VERSION() AS version");
      await connection.end();
      return { ok: true, message: `Connected. MySQL ${(rows as { version: string }[])[0].version}` };
    }
    // sqlite: `connectionString` is a file path, not a URI.
    const BetterSqlite3 = (await import("better-sqlite3")).default;
    const sqlite = new BetterSqlite3(connectionString);
    const { version } = sqlite.prepare("SELECT sqlite_version() AS version").get() as { version: string };
    sqlite.close();
    return { ok: true, message: `Opened ${connectionString}. SQLite ${version}` };
  } catch (err) {
    // A connection-refused/host-unreachable error from `postgres`/`mysql2` often has an empty
    // `.message` (the real detail is on `.code`, e.g. "ECONNREFUSED") — falling back to that, then
    // to the whole stringified error, rather than reporting a blank reason.
    const reason =
      err instanceof Error && err.message
        ? err.message
        : (err as { code?: string })?.code
          ? String((err as { code?: string }).code)
          : String(err);
    return { ok: false, reason };
  }
}

async function main() {
  const driver = (process.env.BEACON_DB_DRIVER ?? "postgres").trim().toLowerCase() as DbDriverCandidate;
  if (driver !== "postgres" && driver !== "mysql" && driver !== "sqlite") {
    console.error(`Unknown BEACON_DB_DRIVER "${driver}" — expected "postgres", "mysql", or "sqlite".`);
    process.exit(1);
  }

  const connectionString =
    driver === "sqlite"
      ? (process.env.BEACON_SQLITE_PATH ?? "./.beacon-sqlite/beacon.db")
      : (process.env.DATABASE_URL ??
        (driver === "postgres" ? "postgres://beacon:beacon@localhost:5432/beacon" : "mysql://beacon:beacon@localhost:3306/beacon"));

  console.log(`Testing a "${driver}" connection...`);
  const result = await testCandidateConnection(driver, connectionString);
  if (result.ok) {
    console.log(`✔ ${result.message}`);
    console.log("\nConnection looks good — safe to run `pnpm --filter @beacon/db run migrate` against this.");
  } else {
    console.error(`✘ Could not connect: ${result.reason}`);
    process.exit(1);
  }
}

// Only run as a script when invoked directly (`tsx src/testConnection.ts`) — not when imported by
// the server route, which just wants `testCandidateConnection` without also reading process.env
// or calling `process.exit`. Same `isMainModule` pattern packages/server/src/index.ts uses.
const isMainModule = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMainModule) {
  main();
}
