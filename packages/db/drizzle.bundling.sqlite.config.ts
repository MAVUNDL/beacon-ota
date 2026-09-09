import { defineConfig } from "drizzle-kit";

export default defineConfig({
  schema: "./src/schema/bundling/sqlite.ts",
  out: "./migrations/bundling/sqlite",
  dialect: "sqlite",
  dbCredentials: {
    url: process.env.BEACON_BUNDLING_SQLITE_PATH ?? "./.beacon-sqlite/bundling.db",
  },
});
