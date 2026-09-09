import { Hono } from "hono";
import { z } from "zod";
import { zValidator } from "@hono/zod-validator";
import { activateBundlingDatabase, isBundlingConfigured } from "@beacon/db";

/**
 * Deliberately unauthenticated and always mounted, regardless of whether the Bundling DB is
 * configured — a brand new install has no org/user rows to check a session against yet, so this
 * can't reuse `requireSession` the way every other route does. `/setup/status` is what the
 * dashboard polls on load to decide "show the app" vs. "show the setup wizard"; `/setup/connect`
 * is the one action that gets a fresh install from nothing to a real, migrated Bundling DB.
 *
 * This never touches the System DB — login/signup are unaffected either way, since nothing about
 * "is there a Bundling DB yet" changes whether an operator can create the first org and log in.
 * The dashboard just has nothing useful to show in the Apps section until both are true.
 */
export const setupRoutes = new Hono();

setupRoutes.get("/setup/status", (c) => {
  return c.json({ configured: isBundlingConfigured() });
});

const ConnectSchema = z.object({
  driver: z.enum(["postgres", "mysql", "sqlite"]),
  connectionString: z.string().min(1),
});

setupRoutes.post("/setup/connect", zValidator("json", ConnectSchema), async (c) => {
  const { driver, connectionString } = c.req.valid("json");
  const result = await activateBundlingDatabase(driver === "sqlite" ? { driver, sqlitePath: connectionString } : { driver, connectionString });
  if (!result.ok) return c.json({ error: result.reason }, 422);
  return c.json({ configured: true });
});
