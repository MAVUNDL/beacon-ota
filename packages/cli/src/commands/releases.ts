import { Command } from "commander";
import ora from "ora";
import pc from "picocolors";
import type { Release } from "@beacon/shared";
import { buildClient, fail } from "../context.js";
import { formatBytes, printKeyValue, printTable, statusColor } from "../format.js";
import { resolveApp, resolveChannel } from "../resolve.js";

/** `Release` plus the `authorName` the server joins in on read (see
 *  `packages/server/src/routes/releases.ts`'s `withAuthorName`) — not part of the strict wire
 *  schema stored per-release, just a display convenience attached when reading releases back. */
type ReleaseWithAuthor = Release & { authorName: string | null };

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

      const { releases: rows } = await client.get<{ releases: ReleaseWithAuthor[] }>(
        `/channels/${channel.id}/releases`,
        { limit: opts.limit },
      );
      if (rows.length === 0) {
        console.log(pc.dim(`No releases yet in ${app.slug}/${channel.name}.`));
        return;
      }
      printTable(
        ["LABEL", "STATUS", "ROLLOUT", "MANDATORY", "DIFF", "AUTHOR", "CREATED"],
        rows.map((r) => [
          `#${r.label}`,
          statusColor(r.status),
          `${r.rolloutPercentage}%`,
          r.isMandatory ? "yes" : "no",
          r.diffSize != null ? formatBytes(r.diffSize) : "—",
          r.authorName ?? pc.dim("—"),
          new Date(r.createdAt).toLocaleString(),
        ]),
      );
    });

  interface PromoteOpts {
    app?: string;
    to: string;
    release: string;
    rollout: string;
    apiUrl?: string;
  }

  releases
    .command("promote")
    .description(
      "Copy an already-uploaded, already-signed release into a different channel of the same app " +
        "— no re-upload, no re-signing. Use this to ship the exact build that passed staging.",
    )
    .option("--app <slug>", "App slug (defaults to .beaconrc.json's appSlug)")
    .requiredOption("--release <label>", "Label of the release to promote (from its source channel)")
    .option("--channel <name>", "Source channel the release currently lives in (defaults to .beaconrc.json's defaultChannel)")
    .requiredOption("--to <channel>", "Target channel name to promote into")
    .option("--rollout <percentage>", "Initial rollout percentage in the target channel (0-100)", "10")
    .option("--api-url <url>", "Dashboard API base URL (overrides stored config)")
    .action(async (opts: PromoteOpts & { channel?: string }) => {
      const { client, resolved } = buildClient({ apiUrl: opts.apiUrl, app: opts.app, channel: opts.channel });
      const app = await resolveApp(client, resolved.appSlug);
      const sourceChannel = await resolveChannel(client, app.id, resolved.defaultChannel);
      const targetChannel = await resolveChannel(client, app.id, opts.to);

      const rolloutNum = Number(opts.rollout);
      if (!Number.isFinite(rolloutNum) || rolloutNum < 0 || rolloutNum > 100) {
        fail(`--rollout must be a number between 0 and 100 (got "${opts.rollout}")`);
      }

      const { releases: sourceReleases } = await client.get<{ releases: Release[] }>(
        `/channels/${sourceChannel.id}/releases`,
        { limit: "200" },
      );
      const source = sourceReleases.find((r) => r.label === Number(opts.release));
      if (!source) fail(`No release #${opts.release} found in ${app.slug}/${sourceChannel.name}`);

      const spinner = ora(`Promoting #${opts.release} to ${app.slug}/${targetChannel.name}`).start();
      try {
        const { release } = await client.post<{ release: Release }>(`/releases/${source!.id}/promote`, {
          targetChannelId: targetChannel.id,
          rolloutPercentage: rolloutNum,
        });
        spinner.succeed(`Promoted to ${app.slug}/${targetChannel.name} as release #${release.label}`);
        printKeyValue({
          id: release.id,
          label: `#${release.label}`,
          promotedFrom: `#${opts.release} (${sourceChannel.name})`,
          rollout: `${release.rolloutPercentage}%`,
          diff: release.diffSize != null ? formatBytes(release.diffSize) : "full bundle (no diff)",
        });
      } catch (err) {
        spinner.fail("Promote failed");
        fail(err instanceof Error ? err.message : String(err));
      }
    });
}
