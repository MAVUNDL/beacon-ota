import { Command } from "commander";
import pc from "picocolors";
import type { Channel } from "@beacon/shared";
import { buildClient } from "../context.js";
import { printTable } from "../format.js";
import { resolveApp, resolveChannel } from "../resolve.js";

interface CreateChannelOpts {
  app?: string;
  name: string;
  apiUrl?: string;
}

interface ListChannelsOpts {
  app?: string;
  apiUrl?: string;
}

interface SetApprovalOpts {
  app?: string;
  channel: string;
  require: string;
  apiUrl?: string;
}

export function registerChannelCommands(program: Command): void {
  const channel = program.command("channel").description("Manage channels within an app");

  channel
    .command("create")
    .description("Create a channel for an app (POST /apps/:appId/channels)")
    .option("--app <slug>", "App slug (defaults to .beaconrc.json's appSlug)")
    .requiredOption("--name <name>", "Channel name (lowercase letters, numbers, hyphens)")
    .option("--api-url <url>", "Dashboard API base URL (overrides stored config)")
    .action(async (opts: CreateChannelOpts) => {
      const { client, resolved } = buildClient({ apiUrl: opts.apiUrl, app: opts.app });
      const app = await resolveApp(client, resolved.appSlug);
      const { channel: created } = await client.post<{ channel: Channel }>(`/apps/${app.id}/channels`, {
        name: opts.name,
      });
      console.log(pc.green(`✔ Created channel "${created.name}" for ${app.slug}`));
    });

  channel
    .command("list")
    .description("List channels for an app (GET /apps/:appId/channels)")
    .option("--app <slug>", "App slug (defaults to .beaconrc.json's appSlug)")
    .option("--api-url <url>", "Dashboard API base URL (overrides stored config)")
    .action(async (opts: ListChannelsOpts) => {
      const { client, resolved } = buildClient({ apiUrl: opts.apiUrl, app: opts.app });
      const app = await resolveApp(client, resolved.appSlug);
      const { channels } = await client.get<{ channels: Channel[] }>(`/apps/${app.id}/channels`);
      if (channels.length === 0) {
        console.log(pc.dim(`No channels yet for ${app.slug}.`));
        return;
      }
      printTable(
        ["NAME", "ID", "CREATED"],
        channels.map((c) => [c.name, c.id, new Date(c.createdAt).toLocaleString()]),
      );
    });

  // Approval gate: a release deployed (or promoted) into a channel with this set starts as
  // "pending_approval" — invisible to every device — until a teammate other than its own creator
  // approves it (`beacon releases approve`). Doesn't touch releases that already exist.
  channel
    .command("set-approval")
    .description("Require a teammate's approval before releases in this channel go live (PATCH /apps/:appId/channels/:channelId)")
    .option("--app <slug>", "App slug (defaults to .beaconrc.json's appSlug)")
    .requiredOption("--channel <name>", "Channel name")
    .requiredOption("--require <true|false>", "Whether releases here require approval before going live")
    .option("--api-url <url>", "Dashboard API base URL (overrides stored config)")
    .action(async (opts: SetApprovalOpts) => {
      const { client, resolved } = buildClient({ apiUrl: opts.apiUrl, app: opts.app });
      const app = await resolveApp(client, resolved.appSlug);
      const target = await resolveChannel(client, app.id, opts.channel);
      const requireApproval = opts.require === "true";
      const { channel: updated } = await client.patch<{ channel: Channel }>(
        `/apps/${app.id}/channels/${target.id}`,
        { requireApproval },
      );
      console.log(
        updated.requireApproval
          ? pc.green(`✔ Releases in ${app.slug}/${updated.name} now require a teammate's approval before going live.`)
          : pc.green(`✔ Releases in ${app.slug}/${updated.name} no longer require approval.`),
      );
    });
}
