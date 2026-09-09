import { defineConfig } from "drizzle-kit";

export default defineConfig({
  schema: "./src/schema/mysql.ts",
  out: "./migrations/mysql",
  dialect: "mysql",
  dbCredentials: {
    url: process.env.DATABASE_URL ?? "mysql://beacon:beacon@localhost:3306/beacon",
  },
});
