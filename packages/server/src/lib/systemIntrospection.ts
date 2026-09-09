import { bundlingDb, getBundlingDriver, sql } from "@beacon/db";

/**
 * Live introspection of the *actual* running Bundling DB — not a description generated from the
 * `schema/bundling/*.ts` TypeScript source, which could in principle drift from what migrations
 * have really been applied (a migration skipped, a manual `ALTER TABLE`, ...). Reading it straight
 * back from the database's own catalog is the more honest source of truth for "what does the
 * schema actually look like right now" and "which migrations actually ran."
 *
 * Deliberately the Bundling DB, not the System DB — this is what backs the dashboard's "Database"
 * settings page, which is specifically about the database an operator connects for OTA release
 * data (see `bundlingClient.ts`'s doc comment). The System DB is a fixed, boot-time deployment
 * detail, not something this page is about.
 */

export interface SchemaTable {
  name: string;
  columns: { name: string; type: string; nullable: boolean }[];
}

export interface AppliedMigration {
  hash: string;
  createdAt: string | null;
}

// `.execute()` exists on the postgres-js/mysql2 drizzle dialects but NOT on sqlite-core's db (a
// sync wrapper over better-sqlite3, exposing `.all()`/`.get()`/`.run()`/`.values()` instead) —
// found by actually running this against a real SQLite connection, not by inspection. Every
// sqlite-specific raw-SQL call in this file goes through this one cast rather than repeating it.
function sqliteAll<T>(rawSql: string): T[] {
  return (bundlingDb as unknown as { all: (q: unknown) => T[] }).all(sql.raw(rawSql));
}

export async function introspectSchema(): Promise<SchemaTable[]> {
  const driver = getBundlingDriver();

  if (driver === "sqlite") {
    const tableRows = sqliteAll<{ name: string }>(
      // `__drizzle_migrations_bundling` (see packages/db/src/migrate.ts) — matched with LIKE
      // rather than an exact name so a pre-existing install's old, unqualified
      // `__drizzle_migrations` table (before kind-specific tracking tables existed) is still
      // hidden from the schema browser too.
      `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '__drizzle_migrations%' ORDER BY name`,
    );
    const tables: SchemaTable[] = [];
    for (const { name } of tableRows) {
      // `name` comes from sqlite_master itself, not user input — safe to interpolate directly.
      const columnRows = sqliteAll<{ name: string; type: string; notnull: number }>(`PRAGMA table_info('${name}')`);
      tables.push({
        name,
        columns: columnRows.map((c) => ({ name: c.name, type: c.type || "text", nullable: c.notnull === 0 })),
      });
    }
    return tables;
  }

  // Postgres and MySQL both implement the ANSI `information_schema` — same query works for both,
  // modulo which schema/database the tables actually live in.
  const schemaFilter = driver === "postgres" ? `table_schema = 'public'` : `table_schema = DATABASE()`;
  const rows = (await bundlingDb.execute(
    sql.raw(`
      SELECT table_name, column_name, data_type, is_nullable
      FROM information_schema.columns
      WHERE ${schemaFilter} AND table_name NOT LIKE '__drizzle_migrations%'
      ORDER BY table_name, ordinal_position
    `),
  )) as unknown as { table_name: string; column_name: string; data_type: string; is_nullable: string }[];

  const byTable = new Map<string, SchemaTable>();
  for (const row of rows) {
    let table = byTable.get(row.table_name);
    if (!table) {
      table = { name: row.table_name, columns: [] };
      byTable.set(row.table_name, table);
    }
    table.columns.push({ name: row.column_name, type: row.data_type, nullable: row.is_nullable === "YES" });
  }
  return [...byTable.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export async function listAppliedMigrations(): Promise<AppliedMigration[]> {
  const driver = getBundlingDriver();
  // Drizzle's own migrator creates this table itself (see each `drizzle-orm/<driver>/migrator`,
  // and packages/db/src/migrate.ts's `migrationsTable()`/`migrationsSchema` args) — named
  // `__drizzle_migrations_bundling` specifically (not the bare `__drizzle_migrations`) so that a
  // System DB sharing this same physical database, as the default zero-config dev setup does, gets
  // its own independent tracking table rather than the two kinds silently sharing — and stomping
  // on — one watermark. Only Postgres puts it in a separate `drizzle_bundling` schema; MySQL/SQLite
  // have no such concept and leave it in the same database as everything else.
  const table = driver === "postgres" ? `"drizzle_bundling"."__drizzle_migrations_bundling"` : "`__drizzle_migrations_bundling`";
  try {
    const rows =
      driver === "sqlite"
        ? sqliteAll<{ hash: string; created_at: number | string | null }>(`SELECT hash, created_at FROM ${table} ORDER BY created_at DESC`)
        : ((await bundlingDb.execute(sql.raw(`SELECT hash, created_at FROM ${table} ORDER BY created_at DESC`))) as unknown as {
            hash: string;
            created_at: number | string | null;
          }[]);
    return rows.map((r) => ({
      hash: r.hash,
      createdAt: r.created_at == null ? null : new Date(Number(r.created_at)).toISOString(),
    }));
  } catch {
    // The migrations table genuinely doesn't exist yet (nothing has ever been migrated) — report
    // an empty history rather than a 500, since "no migrations applied yet" is a real, valid state.
    return [];
  }
}
