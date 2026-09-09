export * from "./enums.js";
export * from "./client.js";
export * from "./portable.js";
export * from "./testConnection.js";

// Re-exported rather than server files importing `and`/`eq`/`sql` from `drizzle-orm` directly:
// pnpm can end up resolving two nominally-separate installed copies of `drizzle-orm` across
// workspace packages that pull in different optional peer dependencies (this package now depends
// on all three of `postgres`/`mysql2`/`better-sqlite3`; packages/server previously depended on
// bare `drizzle-orm` alone) — TypeScript then sees two structurally-identical but *not
// type-identical* `SQL` classes and refuses to unify them ("separate declarations of a private
// property"). Routing every consumer through this single re-export guarantees everyone uses the
// exact same module instance @beacon/db's own schema/client code uses, regardless of what pnpm's
// install layout happens to do elsewhere in the workspace.
export { and, eq, sql } from "drizzle-orm";
