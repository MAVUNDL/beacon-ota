import { defineConfig } from "drizzle-kit";

export default defineConfig({
  schema: "./src/schema/bundling/mysql.ts",
  out: "./migrations/bundling/mysql",
  dialect: "mysql",
  dbCredentials: {
    url: process.env.BEACON_BUNDLING_DATABASE_URL ?? "mysql://beacon:beacon@localhost:3306/beacon_bundling",
  },
});
