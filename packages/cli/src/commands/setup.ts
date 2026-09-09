import { Command, Option } from "commander";
import pc from "picocolors";
import { buildClient, fail } from "../context.js";

type DbDriver = "postgres" | "mysql" | "sqlite";

/**
 * `beacon setup` — the CLI half of the dashboard's setup wizard (shown automatically on a fresh
 * install with no Bundling DB connected yet — see `apps/dashboard/components/setup-wizard.tsx`).
 * Both call the exact same unauthenticated `/setup/*` routes (a brand new install has no org/user
 * rows yet to log in with), so a Beacon instance can be bootstrapped entirely from a script —
 * useful for a Docker entrypoint or CI, where clicking through a browser isn't an option.
 */
export function registerSetupCommands(program: Command): void {
  const setup = program.command("setup").description("Bootstrap a fresh Beacon instance's Bundling DB");

  setup
    .command("status")
    .description("Check whether this instance has a Bundling DB connected yet (GET /setup/status)")
    .option("--api-url <url>", "Dashboard API base URL (overrides stored config)")
    .action(async (opts: { apiUrl?: string }) => {
      // requireAuth: false — a fresh install has no session to have logged into yet.
      const { client } = buildClient({ apiUrl: opts.apiUrl }, { requireAuth: false });
      const { configured } = await client.get<{ configured: boolean }>("/setup/status");
      console.log(configured ? pc.green("✔ Bundling DB is connected") : pc.yellow("✖ No Bundling DB connected yet — run `beacon setup connect`"));
    });

  setup
    .command("connect")
    .description(
      "Connect this fresh instance's Bundling DB: tests it, migrates it, and activates it immediately (POST /setup/connect)",
    )
    .addOption(new Option("--driver <driver>", "Database dialect").choices(["postgres", "mysql", "sqlite"]).makeOptionMandatory())
    .requiredOption("--connection-string <value>", "Connection string (or file path, for sqlite)")
    .option("--api-url <url>", "Dashboard API base URL (overrides stored config)")
    .action(async (opts: { driver: DbDriver; connectionString: string; apiUrl?: string }) => {
      const { client } = buildClient({ apiUrl: opts.apiUrl }, { requireAuth: false });
      try {
        await client.post("/setup/connect", { driver: opts.driver, connectionString: opts.connectionString });
      } catch (err) {
        fail(err instanceof Error ? err.message : String(err));
      }
      console.log(pc.green("✔ Connected — this instance's Bundling DB is live. Sign up for the first org from the dashboard, then `beacon login`."));
    });
}
