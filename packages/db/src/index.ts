export * from "./enums.js";
export * from "./testConnection.js";

// Two separate database contexts — see `systemClient.ts`/`bundlingClient.ts`'s doc comments for
// why this app has two databases, not one. Table exports never collide by name across the two
// (organizations/users/apiKeys/credentials vs. apps/channels/releases/...), so both can be
// re-exported flat from this one package entrypoint without needing subpath imports.
export * from "./systemClient.js";
export * from "./bundlingClient.js";
export * from "./bootstrap.js";
export * from "./migrate.js";

// The four dialect-portable query helpers (`insertReturning`/etc.) are bound per-database-context
// — bundling's under their plain names (most call sites are bundling-side), system's under a
// `system`-prefixed name. See `systemPortable.ts`'s doc comment.
export * from "./bundlingPortable.js";
export * from "./systemPortable.js";

// Re-exported rather than server files importing `and`/`eq`/`sql` from `drizzle-orm` directly:
// pnpm can end up resolving two nominally-separate installed copies of `drizzle-orm` across
// workspace packages that pull in different optional peer dependencies — TypeScript then sees two
// structurally-identical but *not type-identical* `SQL` classes and refuses to unify them
// ("separate declarations of a private property"). Routing every consumer through this single
// re-export guarantees everyone uses the exact same module instance @beacon/db's own schema/client
// code uses, regardless of what pnpm's install layout happens to do elsewhere in the workspace.
export { and, eq, sql, or } from "drizzle-orm";
