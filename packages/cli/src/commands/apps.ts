import { Command, Option } from "commander";
import pc from "picocolors";
import type { App } from "@beacon/shared";
import { buildClient } from "../context.js";
import { printKeyValue, printTable } from "../format.js";

interface CreateAppOpts {
  name: string;
  slug: string;
  platform: "ios" | "android" | "both";
  bundleId: string;
  apiUrl?: string;
}

interface ListAppsOpts {
  apiUrl?: string;
}

export function registerAppsCommands(program: Command): void {
  const apps = program.command("apps").description("Manage apps");

  apps
    .command("create")
    .description(
      "Create a new app. The server seeds production/staging channels and generates an Ed25519 " +
        "signing keypair automatically — the private key is stored encrypted server-side and never returned here.",
    )
    .requiredOption("--name <name>", "Human-readable app name")
    .requiredOption("--slug <slug>", "URL-safe unique slug (lowercase letters, numbers, hyphens)")
    .addOption(new Option("--platform <platform>", "Target platform").choices(["ios", "android", "both"]).makeOptionMandatory())
    .requiredOption("--bundle-id <bundleId>", "Native bundle identifier (iOS bundle id / Android applicationId)")
    .option("--api-url <url>", "Dashboard API base URL (overrides stored config)")
    .action(async (opts: CreateAppOpts) => {
      const { client } = buildClient({ apiUrl: opts.apiUrl });
      const { app } = await client.post<{ app: App }>("/apps", {
        name: opts.name,
        slug: opts.slug,
        platform: opts.platform,
        bundleId: opts.bundleId,
      });
      console.log(pc.green(`✔ Created app "${app.name}" (${app.slug})`));
      printKeyValue({
        id: app.id,
        slug: app.slug,
        platform: app.platform,
        bundleId: app.bundleId,
        signingPublicKey: app.signingPublicKey ? pc.dim("generated (stored server-side)") : pc.dim("none"),
      });
    });

  apps
    .command("list")
    .description("List apps in your org (GET /apps)")
    .option("--api-url <url>", "Dashboard API base URL (overrides stored config)")
    .action(async (opts: ListAppsOpts) => {
      const { client } = buildClient({ apiUrl: opts.apiUrl });
      const { apps: rows } = await client.get<{ apps: App[] }>("/apps");
      if (rows.length === 0) {
        console.log(pc.dim("No apps yet. Create one with `beacon apps create`."));
        return;
      }
      printTable(
        ["SLUG", "NAME", "PLATFORM", "BUNDLE ID", "CREATED"],
        rows.map((a) => [a.slug, a.name, a.platform, a.bundleId, new Date(a.createdAt).toLocaleString()]),
      );
    });
}
