import { defineConfig } from "drizzle-kit";

export default defineConfig({
  schema: "./src/schema/bundling/postgres.ts",
  out: "./migrations/bundling/postgres",
  dialect: "postgresql",
  dbCredentials: {
    url: process.env.BEACON_BUNDLING_DATABASE_URL ?? "postgres://beacon:beacon@localhost:5432/beacon_bundling",
  },
});
