import { db, getDriver, sql } from "@beacon/db";

/**
 * Live introspection of the *actual* running database — not a description generated from the
 * `schema/*.ts` TypeScript source, which could in principle drift from what migrations have
 * really been applied (a migration skipped, a manual `ALTER TABLE`, ...). Reading it straight back
 * from the database's own catalog is the more honest source of truth for "what does the schema
 * actually look like right now" and "which migrations actually ran", which is exactly what an
 * operator wants to see when they ask this question — not what the code merely claims.
 */

export interface SchemaTable {
  name: string;
  columns: { name: string; type: string; nullable: boolean }[];
}

export interface AppliedMigration {
  hash: string;
  createdAt: string | null;
}

export async function introspectSchema(): Promise<SchemaTable[]> {
  const driver = getDriver();

  if (driver === "sqlite") {
    const tableRows = (await db.execute(
      sql.raw(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name != '__drizzle_migrations' ORDER BY name`),
    )) as unknown as { name: string }[];
    const tables: SchemaTable[] = [];
    for (const { name } of tableRows) {
      // `name` comes from sqlite_master itself, not user input — safe to interpolate directly.
      const columnRows = (await db.execute(sql.raw(`PRAGMA table_info('${name}')`))) as unknown as {
        name: string;
        type: string;
        notnull: number;
      }[];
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
  const rows = (await db.execute(
    sql.raw(`
      SELECT table_name, column_name, data_type, is_nullable
      FROM information_schema.columns
      WHERE ${schemaFilter} AND table_name != '__drizzle_migrations'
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
  const driver = getDriver();
  // Drizzle's own migrator creates this table itself (see each `drizzle-orm/<driver>/migrator`) —
  // only Postgres puts it in a separate `drizzle` schema; MySQL/SQLite leave it in the same
  // database as everything else.
  const table = driver === "postgres" ? `"drizzle"."__drizzle_migrations"` : "`__drizzle_migrations`";
  try {
    const rows = (await db.execute(sql.raw(`SELECT hash, created_at FROM ${table} ORDER BY created_at DESC`))) as unknown as {
      hash: string;
      created_at: number | string | null;
    }[];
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
