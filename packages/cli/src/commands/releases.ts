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

  // -----------------------------------------------------------------------------------------
  // Canary/QA device allowlist — ship a release to specific test devices, hidden from everyone
  // else (works even at --rollout 0, unlike percentage alone). See @beacon/core's
  // `isReleaseAvailableToDevice` and packages/server/src/lib/rolloutRules.ts.
  // -----------------------------------------------------------------------------------------
  const allowlist = releases.command("allowlist").description("Manage a release's canary/QA device allowlist");

  interface ReleaseSelectorOpts {
    app?: string;
    channel?: string;
    release: string;
    apiUrl?: string;
  }
  type AllowlistOpts = ReleaseSelectorOpts;

  async function resolveReleaseByLabel(opts: ReleaseSelectorOpts) {
    const { client, resolved } = buildClient({ apiUrl: opts.apiUrl, app: opts.app, channel: opts.channel });
    const app = await resolveApp(client, resolved.appSlug);
    const channel = await resolveChannel(client, app.id, resolved.defaultChannel);
    const { releases: rows } = await client.get<{ releases: Release[] }>(`/channels/${channel.id}/releases`, {
      limit: "200",
    });
    const release = rows.find((r) => r.label === Number(opts.release));
    if (!release) fail(`No release #${opts.release} found in ${app.slug}/${channel.name}`);
    return { client, release: release! };
  }

  allowlist
    .command("add")
    .description("Add device ids to a release's allowlist (POST /releases/:id/allowlist)")
    .option("--app <slug>", "App slug (defaults to .beaconrc.json's appSlug)")
    .option("--channel <name>", "Channel name (defaults to .beaconrc.json's defaultChannel)")
    .requiredOption("--release <label>", "Release label")
    .requiredOption("--device-id <id...>", "One or more device ids to add (repeat the flag or space-separate)")
    .option("--api-url <url>", "Dashboard API base URL (overrides stored config)")
    .action(async (opts: AllowlistOpts & { deviceId: string[] }) => {
      const { client, release } = await resolveReleaseByLabel(opts);
      const { deviceIds } = await client.post<{ deviceIds: string[] }>(`/releases/${release.id}/allowlist`, {
        deviceIds: opts.deviceId,
      });
      console.log(pc.green(`✔ Release #${release.label}'s allowlist now has ${deviceIds.length} device(s):`));
      deviceIds.forEach((id) => console.log(`  ${pc.dim("-")} ${id}`));
    });

  allowlist
    .command("list")
    .description("List the device ids allowlisted for a release (GET /releases/:id/allowlist)")
    .option("--app <slug>", "App slug (defaults to .beaconrc.json's appSlug)")
    .option("--channel <name>", "Channel name (defaults to .beaconrc.json's defaultChannel)")
    .requiredOption("--release <label>", "Release label")
    .option("--api-url <url>", "Dashboard API base URL (overrides stored config)")
    .action(async (opts: AllowlistOpts) => {
      const { client, release } = await resolveReleaseByLabel(opts);
      const { deviceIds } = await client.get<{ deviceIds: string[] }>(`/releases/${release.id}/allowlist`);
      if (deviceIds.length === 0) {
        console.log(pc.dim(`Release #${release.label} has no allowlisted devices.`));
        return;
      }
      console.log(`Release #${release.label}'s allowlisted devices:`);
      deviceIds.forEach((id) => console.log(`  ${pc.dim("-")} ${id}`));
    });

  allowlist
    .command("remove")
    .description("Remove one device id from a release's allowlist (DELETE /releases/:id/allowlist/:deviceId)")
    .option("--app <slug>", "App slug (defaults to .beaconrc.json's appSlug)")
    .option("--channel <name>", "Channel name (defaults to .beaconrc.json's defaultChannel)")
    .requiredOption("--release <label>", "Release label")
    .requiredOption("--device-id <id>", "Device id to remove")
    .option("--api-url <url>", "Dashboard API base URL (overrides stored config)")
    .action(async (opts: AllowlistOpts & { deviceId: string }) => {
      const { client, release } = await resolveReleaseByLabel(opts);
      const { deviceIds } = await client.delete<{ deviceIds: string[] }>(
        `/releases/${release.id}/allowlist/${encodeURIComponent(opts.deviceId)}`,
      );
      console.log(pc.green(`✔ Removed. Release #${release.label}'s allowlist now has ${deviceIds.length} device(s).`));
    });

  // -----------------------------------------------------------------------------------------
  // Scheduled rollout ramp — climb rolloutPercentage to a target over a fixed duration
  // automatically, instead of coming back to bump it by hand. See @beacon/core's rolloutRamp.ts.
  // -----------------------------------------------------------------------------------------
  const ramp = releases.command("ramp").description("Manage a release's scheduled rollout ramp");

  ramp
    .command("start")
    .description("Start a rollout ramp toward a target percentage over a duration (POST /releases/:id/ramp)")
    .option("--app <slug>", "App slug (defaults to .beaconrc.json's appSlug)")
    .option("--channel <name>", "Channel name (defaults to .beaconrc.json's defaultChannel)")
    .requiredOption("--release <label>", "Release label")
    .requiredOption("--to <percentage>", "Target rollout percentage (0-100)")
    .requiredOption("--duration-minutes <n>", "How long the ramp should take to reach the target")
    .option("--api-url <url>", "Dashboard API base URL (overrides stored config)")
    .action(async (opts: ReleaseSelectorOpts & { to: string; durationMinutes: string }) => {
      const target = Number(opts.to);
      const durationMs = Number(opts.durationMinutes) * 60_000;
      if (!Number.isFinite(target) || target < 0 || target > 100) {
        fail(`--to must be a number between 0 and 100 (got "${opts.to}")`);
      }
      if (!Number.isFinite(durationMs) || durationMs <= 0) {
        fail(`--duration-minutes must be a positive number (got "${opts.durationMinutes}")`);
      }

      const { client, release } = await resolveReleaseByLabel(opts);
      const { release: updated } = await client.post<{ release: Release }>(`/releases/${release.id}/ramp`, {
        targetPercentage: target,
        durationMs,
      });
      console.log(
        pc.green(
          `✔ Release #${updated.label} ramping ${updated.rampFromPercentage}% → ${updated.rampToPercentage}% ` +
            `over ${opts.durationMinutes} minute(s)`,
        ),
      );
    });

  ramp
    .command("cancel")
    .description("Cancel a release's active rollout ramp (DELETE /releases/:id/ramp) — leaves rolloutPercentage as-is")
    .option("--app <slug>", "App slug (defaults to .beaconrc.json's appSlug)")
    .option("--channel <name>", "Channel name (defaults to .beaconrc.json's defaultChannel)")
    .requiredOption("--release <label>", "Release label")
    .option("--api-url <url>", "Dashboard API base URL (overrides stored config)")
    .action(async (opts: ReleaseSelectorOpts) => {
      const { client, release } = await resolveReleaseByLabel(opts);
      const { release: updated } = await client.delete<{ release: Release }>(`/releases/${release.id}/ramp`);
      console.log(pc.green(`✔ Ramp cancelled. Release #${updated.label} stays at ${updated.rolloutPercentage}%.`));
    });

  // -----------------------------------------------------------------------------------------
  // Human-readable bundle diff — "what exactly changed" between a release and the one it's
  // compared against, as real text, not the compressed binary patch devices download. See
  // packages/server/src/lib/bundleDiff.ts for the full rationale.
  // -----------------------------------------------------------------------------------------
  interface DiffHunk {
    type: "add" | "remove" | "context";
    value: string;
  }
  interface DiffResponse {
    comparedToLabel: number | null;
    available: boolean;
    reason?: string;
    stats?: { charsAdded: number; charsRemoved: number };
    hunks?: DiffHunk[];
  }

  const MAX_CONTEXT_CHARS = 160;
  /** Long unchanged runs (a real minified bundle can be almost entirely "context" around a small
   *  change) are truncated for terminal display — the dashboard's diff view shows the full thing,
   *  scrollably; a terminal has no such luxury. */
  function truncateContext(value: string): string {
    if (value.length <= MAX_CONTEXT_CHARS) return value;
    const half = Math.floor(MAX_CONTEXT_CHARS / 2);
    return `${value.slice(0, half)}${pc.italic(` …[${value.length - MAX_CONTEXT_CHARS} chars unchanged]… `)}${value.slice(-half)}`;
  }

  releases
    .command("diff")
    .description("Show a human-readable diff between a release and the one it's compared against (GET /releases/:id/diff)")
    .option("--app <slug>", "App slug (defaults to .beaconrc.json's appSlug)")
    .option("--channel <name>", "Channel name (defaults to .beaconrc.json's defaultChannel)")
    .requiredOption("--release <label>", "Release label")
    .option("--api-url <url>", "Dashboard API base URL (overrides stored config)")
    .action(async (opts: ReleaseSelectorOpts) => {
      const { client, release } = await resolveReleaseByLabel(opts);
      const diff = await client.get<DiffResponse>(`/releases/${release.id}/diff`);

      if (!diff.available) {
        console.log(pc.dim(diff.reason ?? "No diff available for this release."));
        return;
      }

      console.log(pc.bold(`Release #${release.label} vs #${diff.comparedToLabel}`));
      console.log(pc.green(`+${diff.stats!.charsAdded}`) + " " + pc.red(`-${diff.stats!.charsRemoved}`) + pc.dim(" characters"));
      console.log();
      for (const hunk of diff.hunks!) {
        if (hunk.type === "add") process.stdout.write(pc.bgGreen(pc.black(hunk.value)));
        else if (hunk.type === "remove") process.stdout.write(pc.bgRed(pc.black(hunk.value)));
        else process.stdout.write(pc.dim(truncateContext(hunk.value)));
      }
      console.log();
    });
}
