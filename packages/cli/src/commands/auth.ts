import { Command } from "commander";
import * as clack from "@clack/prompts";
import pc from "picocolors";
import { ApiClient, ApiError } from "../api.js";
import { DEFAULT_API_URL, clearGlobalConfig, globalConfigPath, readGlobalConfig, writeGlobalConfig } from "../config.js";
import { buildClient } from "../context.js";
import { printKeyValue } from "../format.js";
import { promptPassword, promptText } from "../prompts.js";

interface LoginOpts {
  apiUrl?: string;
  email?: string;
  password?: string;
}

interface WhoamiOpts {
  apiUrl?: string;
}

export function registerAuthCommands(program: Command): void {
  program
    .command("login")
    .description("Authenticate against a Beacon dashboard API and store the session in ~/.beacon/config.json")
    .option("--api-url <url>", `Dashboard API base URL (default: ${DEFAULT_API_URL})`)
    .option("--email <email>", "Account email (skips the interactive prompt)")
    .option("--password <password>", "Account password (skips the interactive prompt)")
    .action(async (opts: LoginOpts) => {
      const existing = readGlobalConfig();
      clack.intro(pc.bold("beacon login"));

      const apiUrl = opts.apiUrl ?? (await promptText("Dashboard API URL", existing.apiUrl ?? DEFAULT_API_URL));
      const email = opts.email ?? (await promptText("Email"));
      const password = opts.password ?? (await promptPassword("Password"));

      const spinner = clack.spinner();
      spinner.start("Signing in");
      try {
        const client = new ApiClient({ apiUrl });
        const { token, user } = await client.post<{
          token: string;
          user: { id: string; name: string; email: string; role: string };
        }>("/auth/login", { email, password });

        writeGlobalConfig({ apiUrl, token });
        spinner.stop(pc.green(`Signed in as ${user.email} (${user.role})`));
        clack.outro(`Saved credentials to ${globalConfigPath()}`);
      } catch (err) {
        spinner.stop(pc.red("Sign-in failed"));
        clack.outro(err instanceof ApiError ? err.message : err instanceof Error ? err.message : String(err));
        process.exit(1);
      }
    });

  program
    .command("logout")
    .description("Clear the locally stored session")
    .action(() => {
      clearGlobalConfig();
      console.log(pc.green("✔ Logged out."));
    });

  program
    .command("whoami")
    .description("Show the currently authenticated user (GET /auth/me)")
    .option("--api-url <url>", "Dashboard API base URL (overrides stored config)")
    .action(async (opts: WhoamiOpts) => {
      const { client, resolved } = buildClient({ apiUrl: opts.apiUrl });
      const me = await client.get<{ id: string; name: string; email: string; role: string; orgId: string }>(
        "/auth/me",
      );
      printKeyValue({
        apiUrl: resolved.apiUrl,
        id: me.id,
        name: me.name,
        email: me.email,
        role: me.role,
        orgId: me.orgId,
      });
    });
}
