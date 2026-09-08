import { fileURLToPath } from "node:url";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";

const connectionString = process.env.DATABASE_URL ?? "postgres://beacon:beacon@localhost:5432/beacon";

async function main() {
  const sql = postgres(connectionString, { max: 1 });
  const db = drizzle(sql);
  console.log(`Running migrations against ${connectionString.replace(/:[^:@]+@/, ":****@")} ...`);
  // `new URL(...).pathname` leaves a leading "/" before the drive letter on Windows
  // (e.g. "/C:/Users/...", which isn't a valid filesystem path there) — fileURLToPath handles
  // this correctly on every platform.
  await migrate(db, { migrationsFolder: fileURLToPath(new URL("../migrations", import.meta.url)) });
  console.log("Migrations complete.");
  await sql.end();
}

main().catch((err) => {
  console.error("Migration failed:", err);
  process.exit(1);
});
