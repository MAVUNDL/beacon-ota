import { scryptSync, randomBytes } from "node:crypto";
import { systemDb, organizations, users } from "./systemClient.js";
import { bundlingDb, apps, channels } from "./bundlingClient.js";
import { systemInsertReturning } from "./systemPortable.js";
import { insertReturning } from "./bundlingPortable.js";

function hashPassword(password: string): string {
  const salt = randomBytes(16).toString("hex");
  const hash = scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${hash}`;
}

async function main() {
  console.log("Seeding demo organization, user, app, and channels...");

  // Idempotent by checking first rather than leaning on each dialect's own "insert or do
  // nothing" syntax (Postgres/SQLite's `ON CONFLICT DO NOTHING` vs. MySQL's `INSERT IGNORE`/`ON
  // DUPLICATE KEY UPDATE`) — this is a one-off dev convenience script, not a hot path, so the
  // extra round trip per row is a non-issue, and it reads the same regardless of which dialect
  // is active.
  let orgRow = await systemDb.query.organizations.findFirst({ where: (o, { eq }) => eq(o.slug, "demo-org") });
  if (!orgRow) {
    orgRow = await systemInsertReturning<typeof organizations.$inferSelect>(organizations, { name: "Demo Org", slug: "demo-org" });
  }

  const existingUser = await systemDb.query.users.findFirst({ where: (u, { eq }) => eq(u.email, "demo@beacon.dev") });
  if (!existingUser) {
    await systemInsertReturning(users, {
      orgId: orgRow.id,
      email: "demo@beacon.dev",
      name: "Demo User",
      passwordHash: hashPassword("beacon-demo"),
      role: "owner",
    });
  }

  // Apps/channels live in the Bundling DB — see `bundlingClient.ts`'s doc comment. `orgId` here is
  // a soft reference to the System DB row above, not a real foreign key (the two databases can't
  // share one).
  let appRow = await bundlingDb.query.apps.findFirst({ where: (a, { eq }) => eq(a.slug, "demo-app") });
  if (!appRow) {
    appRow = await insertReturning<typeof apps.$inferSelect>(apps, {
      orgId: orgRow.id,
      name: "Demo React Native App",
      slug: "demo-app",
      platform: "both",
      bundleId: "com.beacon.demo",
    });
  }

  for (const name of ["production", "staging"]) {
    const existingChannel = await bundlingDb.query.channels.findFirst({
      where: (c, { and, eq }) => and(eq(c.appId, appRow.id), eq(c.name, name)),
    });
    if (!existingChannel) await insertReturning(channels, { appId: appRow.id, name });
  }

  console.log("Seed complete.");
  console.log(`  Org:   ${orgRow.slug} (${orgRow.id})`);
  console.log(`  User:  demo@beacon.dev / beacon-demo`);
  console.log(`  App:   ${appRow.slug} (${appRow.id})`);
  process.exit(0);
}

main().catch((err) => {
  console.error("Seed failed:", err);
  process.exit(1);
});
