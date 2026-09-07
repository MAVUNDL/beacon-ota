import { Command } from "commander";
import * as clack from "@clack/prompts";
import pc from "picocolors";
import { ApiClient } from "../api.js";
import { DEFAULT_API_URL, projectConfigPath, readGlobalConfig, writeProjectConfig } from "../config.js";
import { promptSelect, promptText } from "../prompts.js";

interface InitOpts {
  app?: string;
  channel?: string;
}

export function registerInitCommand(program: Command): void {
  program
    .command("init")
    .description(
      "Scaffold a .beaconrc.json in the current directory ({ appSlug, defaultChannel }) so " +
        "deploy/rollout/rollback can omit --app/--channel when run from inside this project.",
    )
    .option("--app <slug>", "App slug (skips the prompt)")
    .option("--channel <name>", "Default channel name (skips the prompt)")
    .action(async (opts: InitOpts) => {
      clack.intro(pc.bold("beacon init"));

      let appSlug = opts.app;
      let defaultChannel = opts.channel;

      // Best-effort: if we're already logged in, offer a picklist of real apps instead of free text.
      if (!appSlug) {
        const global = readGlobalConfig();
        if (global.token) {
          try {
            const client = new ApiClient({ apiUrl: global.apiUrl ?? DEFAULT_API_URL, token: global.token });
            const { apps } = await client.get<{ apps: { slug: string; name: string }[] }>("/apps");
            if (apps.length > 0) {
              appSlug = await promptSelect(
                "App",
                apps.map((a) => ({ value: a.slug, label: `${a.name} (${a.slug})` })),
              );
            }
          } catch {
            // Not fatal — fall back to a free-text prompt below.
          }
        }
      }

      if (!appSlug) appSlug = await promptText("App slug");
      if (!defaultChannel) defaultChannel = await promptText("Default channel", "production");

      writeProjectConfig({ appSlug, defaultChannel });
      clack.outro(`Wrote ${projectConfigPath()} — { appSlug: "${appSlug}", defaultChannel: "${defaultChannel}" }`);
    });
}
