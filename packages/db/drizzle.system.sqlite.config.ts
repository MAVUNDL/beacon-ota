import { defineConfig } from "drizzle-kit";

export default defineConfig({
  schema: "./src/schema/system/sqlite.ts",
  out: "./migrations/system/sqlite",
  dialect: "sqlite",
  dbCredentials: {
    url: process.env.BEACON_SYSTEM_SQLITE_PATH ?? "./.beacon-sqlite/system.db",
  },
});
