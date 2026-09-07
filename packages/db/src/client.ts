import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema.js";

const connectionString = process.env.DATABASE_URL ?? "postgres://beacon:beacon@localhost:5432/beacon";

// A single shared connection pool for the process (server + CLI + migration scripts).
const queryClient = postgres(connectionString);

export const db = drizzle(queryClient, { schema });
export type Database = typeof db;
