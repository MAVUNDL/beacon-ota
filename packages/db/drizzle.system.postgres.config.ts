import { defineConfig } from "drizzle-kit";

export default defineConfig({
  schema: "./src/schema/system/postgres.ts",
  out: "./migrations/system/postgres",
  dialect: "postgresql",
  dbCredentials: {
    url: process.env.BEACON_SYSTEM_DATABASE_URL ?? "postgres://beacon:beacon@localhost:5432/beacon_system",
  },
});
