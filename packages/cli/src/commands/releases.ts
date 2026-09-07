import { Command } from "commander";
import pc from "picocolors";
import type { Release } from "@beacon/shared";
import { buildClient } from "../context.js";
import { formatBytes, printTable, statusColor } from "../format.js";
import { resolveApp, resolveChannel } from "../resolve.js";

interface ReleasesListOpts {
  app?: string;
  channel?: string;
  limit: string;
  apiUrl?: string;
}

export function registerReleasesCommands(program: Command): void {
  const releases = program.command("releases").description("Inspect releases");

  releases
    .command("list")
    .description("List releases in a channel (GET /channels/:channelId/releases)")
    .option("--app <slug>", "App slug (defaults to .beaconrc.json's appSlug)")
    .option("--channel <name>", "Channel name (defaults to .beaconrc.json's defaultChannel)")
    .option("--limit <n>", "Max releases to show", "50")
    .option("--api-url <url>", "Dashboard API base URL (overrides stored config)")
    .action(async (opts: ReleasesListOpts) => {
      const { client, resolved } = buildClient({ apiUrl: opts.apiUrl, app: opts.app, channel: opts.channel });
      const app = await resolveApp(client, resolved.appSlug);
      const channel = await resolveChannel(client, app.id, resolved.defaultChannel);

      const { releases: rows } = await client.get<{ releases: Release[] }>(`/channels/${channel.id}/releases`, {
        limit: opts.limit,
      });
      if (rows.length === 0) {
        console.log(pc.dim(`No releases yet in ${app.slug}/${channel.name}.`));
        return;
      }
      printTable(
        ["LABEL", "STATUS", "ROLLOUT", "MANDATORY", "DIFF", "CREATED"],
        rows.map((r) => [
          `#${r.label}`,
          statusColor(r.status),
          `${r.rolloutPercentage}%`,
          r.isMandatory ? "yes" : "no",
          r.diffSize != null ? formatBytes(r.diffSize) : "—",
          new Date(r.createdAt).toLocaleString(),
        ]),
      );
    });
}
