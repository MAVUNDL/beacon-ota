import { randomUUID } from "node:crypto";
import { eq, type SQL } from "drizzle-orm";
import type { DbDriver } from "./systemClient.js";

/**
 * MySQL has no `RETURNING` clause (unlike Postgres and SQLite, which both support it natively) —
 * every route in this codebase that used to write `const [x] = await db.insert(t).values(v).returning()`
 * needs a dialect-portable equivalent instead. These four helpers are that equivalent: on
 * Postgres/SQLite they're a thin pass-through to `.returning()`; on MySQL they generate the row's
 * id in application code *before* the write (rather than leaning on the database to generate one
 * and hand it back, which MySQL structurally can't do here) and re-select the row afterward by
 * that known id.
 *
 * Generic over *which* database they run against — bound once per database context in
 * `systemPortable.ts` (the System DB) and `bundlingPortable.ts` (the Bundling DB) rather than
 * hardcoded to a single `db`, since this app now has two. Every table in both databases already
 * uses an application-generated UUID primary key named `id` (see each dialect schema file's
 * shared doc comment) specifically so this works — there's no database-side auto-increment or
 * default to race against.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyTable = any;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyDb = any;

export interface PortableContext {
  db: AnyDb;
  driver: () => DbDriver;
}

export function makePortableHelpers({ db, driver }: PortableContext) {
  /** Inserts one row and returns it, the same as `db.insert(table).values(values).returning()`
   *  destructured to its single row — works identically regardless of which dialect is active. */
  async function insertReturning<Row extends Record<string, unknown>>(table: AnyTable, values: Record<string, unknown>): Promise<Row> {
    const id = (values.id as string | undefined) ?? randomUUID();
    const withId = { ...values, id };

    if (driver() === "mysql") {
      await db.insert(table).values(withId);
      const [row] = await db.select().from(table).where(eq(table.id, id));
      return row as Row;
    }

    const [row] = await db.insert(table).values(withId).returning();
    return row as Row;
  }

  /** Updates the row(s) matching `where` and returns the single updated row (looked up by `id`)
   *  back, the same as `db.update(table).set(values).where(where).returning()` destructured to
   *  its single row. Returns `undefined` if `where` matched nothing.
   *
   *  Every real call site in this codebase updates (at most) one row, addressed by its own `id` —
   *  `where` is often a compound condition for authorization (e.g. `id = ? AND org_id = ?`), not
   *  just the id alone, so on MySQL this reads which row (if any) that full condition matches
   *  *before* writing, then re-selects by that row's id afterward — it doesn't assume `where` is
   *  already just `eq(table.id, ...)`. */
  async function updateReturning<Row extends Record<string, unknown>>(
    table: AnyTable,
    values: Record<string, unknown>,
    // `SQL | undefined` (not just `SQL`) purely because drizzle's own `and()`/`or()` helpers are
    // typed to return `undefined` when given zero conditions — every real call site here always
    // passes at least one, so this never actually happens; the check below exists only so an
    // accidental future zero-condition call fails loudly instead of silently updating every row.
    where: SQL | undefined,
  ): Promise<Row | undefined> {
    if (!where) throw new Error("updateReturning: `where` must not be empty — refusing to update every row in the table.");
    if (driver() === "mysql") {
      const [before] = await db.select({ id: table.id }).from(table).where(where);
      if (!before) return undefined;
      await db.update(table).set(values).where(where);
      const [row] = await db.select().from(table).where(eq(table.id, (before as { id: string }).id));
      return row as Row;
    }

    const [row] = await db.update(table).set(values).where(where).returning();
    return row as Row | undefined;
  }

  /** Deletes the row(s) matching `where` and reports whether anything actually existed to delete —
   *  the same information every existing call site got from `.returning({ id: table.id }).length`.
   *  Always checks with a `SELECT` first rather than trying to interpret each dialect's own delete
   *  result shape (Postgres/SQLite hand back the deleted rows via `.returning()`; MySQL's mysql2
   *  driver instead reports an `affectedRows` count on its own result object) — one extra round
   *  trip, same behavior everywhere, no per-dialect result parsing to get subtly wrong. */
  async function deleteAndCheck(table: AnyTable, where: SQL | undefined): Promise<boolean> {
    if (!where) throw new Error("deleteAndCheck: `where` must not be empty — refusing to delete every row in the table.");
    const [existing] = await db.select({ id: table.id }).from(table).where(where);
    if (!existing) return false;
    await db.delete(table).where(where);
    return true;
  }

  /** Inserts a row, or updates it if a row with the same unique key already exists — the portable
   *  equivalent of Postgres/SQLite's `.onConflictDoUpdate()` (MySQL has no such single-statement
   *  syntax; its closest equivalent, `.onDuplicateKeyUpdate()`, is a different method entirely).
   *  `findExisting` is a caller-supplied lookup by whatever unique key actually matters for that
   *  table. */
  async function upsertReturning<Row extends Record<string, unknown>>(
    table: AnyTable,
    findExisting: () => Promise<{ id: string } | undefined>,
    insertValues: Record<string, unknown>,
    updateValues: Record<string, unknown>,
  ): Promise<Row> {
    const existing = await findExisting();
    if (existing) {
      const updated = await updateReturning<Row>(table, updateValues, eq(table.id, existing.id));
      return updated!;
    }
    return insertReturning<Row>(table, insertValues);
  }

  return { insertReturning, updateReturning, deleteAndCheck, upsertReturning };
}
