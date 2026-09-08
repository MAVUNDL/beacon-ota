import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema.js";

const connectionString = process.env.DATABASE_URL ?? "postgres://beacon:beacon@localhost:5432/beacon";

// A single shared connection pool for the process (server + CLI + migration scripts).
const queryClient = postgres(connectionString);

export const db = drizzle(queryClient, { schema });
export type Database = typeof db;

/**
 * Closes the shared connection pool. The long-running server process never calls this (it's meant
 * to live for the process's whole lifetime), but a `vitest run` process does need to — a `postgres`
 * client's open TCP socket is a real Node event-loop handle, and without closing it a test suite
 * that imports anything touching `db` (e.g. `routes/releases.test.ts`) hangs after its tests finish
 * instead of exiting. Call once, in an `afterAll`.
 */
export async function closeDb(): Promise<void> {
  await queryClient.end();
}
