import { scryptSync, randomBytes } from "node:crypto";
import { db } from "./client.js";
import { apps, channels, organizations, users } from "./schema.js";

function hashPassword(password: string): string {
  const salt = randomBytes(16).toString("hex");
  const hash = scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${hash}`;
}

async function main() {
  console.log("Seeding demo organization, user, app, and channels...");

  const [org] = await db
    .insert(organizations)
    .values({ name: "Demo Org", slug: "demo-org" })
    .onConflictDoNothing()
    .returning();

  const orgRow = org ?? (await db.query.organizations.findFirst({ where: (o, { eq }) => eq(o.slug, "demo-org") }));
  if (!orgRow) throw new Error("Failed to create or find demo org");

  await db
    .insert(users)
    .values({
      orgId: orgRow.id,
      email: "demo@beacon.dev",
      name: "Demo User",
      passwordHash: hashPassword("beacon-demo"),
      role: "owner",
    })
    .onConflictDoNothing();

  const [app] = await db
    .insert(apps)
    .values({
      orgId: orgRow.id,
      name: "Demo React Native App",
      slug: "demo-app",
      platform: "both",
      bundleId: "com.beacon.demo",
    })
    .onConflictDoNothing()
    .returning();

  const appRow = app ?? (await db.query.apps.findFirst({ where: (a, { eq }) => eq(a.slug, "demo-app") }));
  if (!appRow) throw new Error("Failed to create or find demo app");

  await db
    .insert(channels)
    .values([
      { appId: appRow.id, name: "production" },
      { appId: appRow.id, name: "staging" },
    ])
    .onConflictDoNothing();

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
