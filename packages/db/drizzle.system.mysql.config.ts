import { defineConfig } from "drizzle-kit";

export default defineConfig({
  schema: "./src/schema/system/mysql.ts",
  out: "./migrations/system/mysql",
  dialect: "mysql",
  dbCredentials: {
    url: process.env.BEACON_SYSTEM_DATABASE_URL ?? "mysql://beacon:beacon@localhost:3306/beacon_system",
  },
});
