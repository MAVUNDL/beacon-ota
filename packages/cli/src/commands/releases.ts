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
  // Approval gate — a release deployed (or promoted) into a channel with `requireApproval` set
  // (see `beacon channel set-approval`) starts as "pending_approval" and is invisible to every
  // device until this fires. The server rejects self-approval — this is here so approving isn't
  // dashboard-only, not to work around who's allowed to click it.
  // -----------------------------------------------------------------------------------------
  releases
    .command("approve")
    .description("Approve a release awaiting a teammate's review (POST /releases/:id/approve)")
    .option("--app <slug>", "App slug (defaults to .beaconrc.json's appSlug)")
    .option("--channel <name>", "Channel name (defaults to .beaconrc.json's defaultChannel)")
    .requiredOption("--release <label>", "Release label")
    .option("--api-url <url>", "Dashboard API base URL (overrides stored config)")
    .action(async (opts: ReleaseSelectorOpts) => {
      const { client, release } = await resolveReleaseByLabel(opts);
      try {
        const { release: updated } = await client.post<{ release: Release }>(`/releases/${release.id}/approve`, {});
        console.log(pc.green(`✔ Release #${updated.label} approved and is now active (${updated.rolloutPercentage}%).`));
      } catch (err) {
        fail(err instanceof Error ? err.message : String(err));
      }
    });

  releases
    .command("reject")
    .description("Reject a release awaiting a teammate's review — parks it as disabled (POST /releases/:id/reject)")
    .option("--app <slug>", "App slug (defaults to .beaconrc.json's appSlug)")
    .option("--channel <name>", "Channel name (defaults to .beaconrc.json's defaultChannel)")
    .requiredOption("--release <label>", "Release label")
    .option("--api-url <url>", "Dashboard API base URL (overrides stored config)")
    .action(async (opts: ReleaseSelectorOpts) => {
      const { client, release } = await resolveReleaseByLabel(opts);
      try {
        const { release: updated } = await client.post<{ release: Release }>(`/releases/${release.id}/reject`, {});
        console.log(pc.yellow(`✔ Release #${updated.label} rejected and disabled — it never went live.`));
      } catch (err) {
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
    return { client, app, channel, release: release! };
  }

  /** Resolves `--compare-to <label>` (optionally with `--compare-to-channel <name>`, defaulting
   *  to the same channel as `--channel`) into a release id — for `diff`/`files`'s ability to
   *  compare against ANY release of the app, e.g. a staging release vs. what's live in
   *  production, not just the one the server would auto-pick. */
  async function resolveCompareToReleaseId(
    client: Awaited<ReturnType<typeof buildClient>>["client"],
    app: Awaited<ReturnType<typeof resolveApp>>,
    defaultChannelName: string | undefined,
    compareToLabel: string | undefined,
    compareToChannelName: string | undefined,
  ): Promise<string | undefined> {
    if (!compareToLabel) return undefined;
    const channel = await resolveChannel(client, app.id, compareToChannelName ?? defaultChannelName);
    const { releases: rows } = await client.get<{ releases: Release[] }>(`/channels/${channel.id}/releases`, {
      limit: "200",
    });
    const release = rows.find((r) => r.label === Number(compareToLabel));
    if (!release) fail(`No release #${compareToLabel} found in ${app.slug}/${channel.name}`);
    return release!.id;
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
  // compared against, as real text, not the compressed binary patch devices download. The server
  // beautifies both bundles before diffing and returns real line-based hunks (line numbers, a few
  // lines of context, word-level highlight within changed lines) — the same shape GitHub's own
  // diff view uses. See packages/server/src/lib/bundleDiff.ts for the full rationale.
  // -----------------------------------------------------------------------------------------
  interface DiffSegment {
    text: string;
    changed: boolean;
  }
  interface DiffLine {
    type: "add" | "remove" | "context";
    oldLineNumber: number | null;
    newLineNumber: number | null;
    segments: DiffSegment[];
  }
  interface DiffHunk {
    oldStart: number;
    oldLines: number;
    newStart: number;
    newLines: number;
    lines: DiffLine[];
  }
  interface DiffFile {
    moduleId: number;
    status: "added" | "removed" | "modified";
    beautified: boolean;
    stats: { linesAdded: number; linesRemoved: number };
    hunks: DiffHunk[];
  }
  interface DiffResponse {
    comparedToLabel: number | null;
    available: boolean;
    reason?: string;
    beautified?: boolean;
    stats?: { linesAdded: number; linesRemoved: number };
    hunks?: DiffHunk[];
    files?: DiffFile[] | null;
    filesNote?: string;
  }

  function renderHunks(hunks: DiffHunk[]): void {
    hunks.forEach((hunk, i) => {
      if (i > 0) console.log(pc.dim("        ⋯"));
      console.log(pc.cyan(`@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`));
      for (const line of hunk.lines) renderDiffLine(line);
    });
  }

  function renderDiffLine(line: DiffLine): void {
    const oldNo = (line.oldLineNumber ?? "").toString().padStart(5);
    const newNo = (line.newLineNumber ?? "").toString().padStart(5);
    const marker = line.type === "add" ? "+" : line.type === "remove" ? "-" : " ";
    const gutter = pc.dim(`${oldNo} ${newNo} ${marker} `);

    const body = line.segments
      .map((seg) => {
        if (!seg.changed) return seg.text;
        if (line.type === "add") return pc.bgGreen(pc.black(seg.text));
        if (line.type === "remove") return pc.bgRed(pc.black(seg.text));
        return seg.text;
      })
      .join("");

    const colored = line.type === "add" ? pc.green(body) : line.type === "remove" ? pc.red(body) : body;
    console.log(gutter + colored);
  }

  releases
    .command("diff")
    .description("Show a human-readable diff between a release and the one it's compared against (GET /releases/:id/diff)")
    .option("--app <slug>", "App slug (defaults to .beaconrc.json's appSlug)")
    .option("--channel <name>", "Channel name (defaults to .beaconrc.json's defaultChannel)")
    .requiredOption("--release <label>", "Release label")
    .option("--compare-to <label>", "Diff against this release instead of the one the server would auto-pick")
    .option("--compare-to-channel <name>", "Channel of --compare-to, if different from --channel (e.g. comparing against production from staging)")
    .option("--api-url <url>", "Dashboard API base URL (overrides stored config)")
    .action(async (opts: ReleaseSelectorOpts & { compareTo?: string; compareToChannel?: string }) => {
      const { client, app, channel, release } = await resolveReleaseByLabel(opts);
      const compareTo = await resolveCompareToReleaseId(client, app, channel.name, opts.compareTo, opts.compareToChannel);
      const diff = await client.get<DiffResponse>(`/releases/${release.id}/diff`, compareTo ? { compareTo } : undefined);

      if (!diff.available) {
        console.log(pc.dim(diff.reason ?? "No diff available for this release."));
        return;
      }

      console.log(pc.bold(`Release #${release.label} vs #${diff.comparedToLabel}`));
      console.log(pc.green(`+${diff.stats!.linesAdded}`) + " " + pc.red(`-${diff.stats!.linesRemoved}`) + pc.dim(" lines"));
      if (!diff.beautified) console.log(pc.dim("(shown as-is — could not be reformatted for display)"));
      console.log();

      if (!diff.hunks || diff.hunks.length === 0) {
        console.log(pc.dim("No visible differences once reformatted — the underlying bytes changed, but not the code."));
        return;
      }

      renderHunks(diff.hunks);
      console.log();
    });

  // -----------------------------------------------------------------------------------------
  // Same diff, broken down by "file" — the closest thing to a file a release bundle actually
  // retains is Metro's own module boundary (a release build strips original file paths entirely;
  // see splitBundleIntoModules's doc comment in packages/server/src/lib/bundleDiff.ts for why).
  // Mirrors GitHub's PR "Files changed" tab: only modules that actually differ are listed.
  // -----------------------------------------------------------------------------------------
  releases
    .command("files")
    .description("Show the diff broken down by Metro module — the closest thing to \"files changed\" a release bundle retains (GET /releases/:id/diff)")
    .option("--app <slug>", "App slug (defaults to .beaconrc.json's appSlug)")
    .option("--channel <name>", "Channel name (defaults to .beaconrc.json's defaultChannel)")
    .requiredOption("--release <label>", "Release label")
    .option("--compare-to <label>", "Diff against this release instead of the one the server would auto-pick")
    .option("--compare-to-channel <name>", "Channel of --compare-to, if different from --channel (e.g. comparing against production from staging)")
    .option("--api-url <url>", "Dashboard API base URL (overrides stored config)")
    .action(async (opts: ReleaseSelectorOpts & { compareTo?: string; compareToChannel?: string }) => {
      const { client, app, channel, release } = await resolveReleaseByLabel(opts);
      const compareTo = await resolveCompareToReleaseId(client, app, channel.name, opts.compareTo, opts.compareToChannel);
      const diff = await client.get<DiffResponse>(`/releases/${release.id}/diff`, compareTo ? { compareTo } : undefined);

      if (!diff.available) {
        console.log(pc.dim(diff.reason ?? "No diff available for this release."));
        return;
      }

      if (!diff.files) {
        console.log(
          pc.dim(
            "This bundle doesn't look like a standard Metro bundle we can confidently split into files — " +
              "run `beacon releases diff` for the whole-bundle diff instead.",
          ),
        );
        return;
      }

      console.log(pc.bold(`Release #${release.label} vs #${diff.comparedToLabel}`));
      console.log(pc.dim(`${diff.files.length} file${diff.files.length === 1 ? "" : "s"} changed`));
      if (diff.filesNote) console.log(pc.yellow(diff.filesNote));
      console.log();

      if (diff.files.length === 0) {
        console.log(pc.dim("No visible differences once reformatted — the underlying bytes changed, but not the code."));
        return;
      }

      const statusColor = { added: pc.green, removed: pc.red, modified: pc.yellow } as const;
      diff.files.forEach((file, i) => {
        if (i > 0) console.log();
        const status = statusColor[file.status](file.status.toUpperCase());
        console.log(
          pc.bold(`Module #${file.moduleId}`) +
            ` ${status} ` +
            pc.green(`+${file.stats.linesAdded}`) +
            " " +
            pc.red(`-${file.stats.linesRemoved}`),
        );
        renderHunks(file.hunks);
      });
      console.log();
    });

  // -----------------------------------------------------------------------------------------
  // Real React Native source — App.tsx, components/*.tsx, actual file paths and actual
  // human-authored code, not anything derived from the bundle. Only exists when `beacon deploy`
  // ran inside a git checkout and the previous release's commit was still available locally to
  // diff against — see packages/server/src/lib/sourceDiff.ts for the full rationale on why this
  // is a local `git diff` captured at deploy time rather than a live call to a hosted git
  // provider's API.
  // -----------------------------------------------------------------------------------------
  interface SourceDiffFile {
    oldPath: string | null;
    newPath: string | null;
    status: "added" | "removed" | "modified" | "renamed";
    binary: boolean;
    stats: { linesAdded: number; linesRemoved: number };
    hunks: DiffHunk[];
  }
  interface SourceDiffResponse {
    comparedToLabel: number | null;
    available: boolean;
    reason?: string;
    commitSha?: string;
    files?: SourceDiffFile[];
  }

  releases
    .command("source")
    .description('Show the real source diff for a release — actual files, actual code, not the bundle (GET /releases/:id/source-diff)')
    .option("--app <slug>", "App slug (defaults to .beaconrc.json's appSlug)")
    .option("--channel <name>", "Channel name (defaults to .beaconrc.json's defaultChannel)")
    .requiredOption("--release <label>", "Release label")
    .option("--api-url <url>", "Dashboard API base URL (overrides stored config)")
    .action(async (opts: ReleaseSelectorOpts) => {
      const { client, release } = await resolveReleaseByLabel(opts);
      const diff = await client.get<SourceDiffResponse>(`/releases/${release.id}/source-diff`);

      if (!diff.available) {
        console.log(pc.dim(diff.reason ?? "No source diff available for this release."));
        return;
      }

      console.log(
        pc.bold(`Release #${release.label}`) +
          (diff.comparedToLabel != null ? pc.dim(` vs #${diff.comparedToLabel}`) : "") +
          pc.dim(` — commit ${diff.commitSha!.slice(0, 7)}`),
      );
      console.log(pc.dim(`${diff.files!.length} file${diff.files!.length === 1 ? "" : "s"} changed`));
      console.log();

      const statusColor = { added: pc.green, removed: pc.red, modified: pc.yellow, renamed: pc.cyan } as const;
      diff.files!.forEach((file, i) => {
        if (i > 0) console.log();
        const path = file.status === "renamed" ? `${file.oldPath} → ${file.newPath}` : (file.newPath ?? file.oldPath);
        const status = statusColor[file.status](file.status.toUpperCase());
        console.log(
          pc.bold(path) + ` ${status} ` + pc.green(`+${file.stats.linesAdded}`) + " " + pc.red(`-${file.stats.linesRemoved}`),
        );
        if (file.binary) console.log(pc.dim("  binary file, no text diff to show"));
        else renderHunks(file.hunks);
      });
      console.log();
    });

  // -----------------------------------------------------------------------------------------
  // The whole project at a release's commit, browsable — GitHub's "Code" tab, not its diff view.
  // Same capture mechanism as `source`/`diff`: a real local git read at deploy time, no hosted git
  // provider API. See packages/server/src/lib/... — actually stored via a deterministic storage
  // key, not a DB column; see releases.ts's projectFilesStorageKey.
  // -----------------------------------------------------------------------------------------
  interface ProjectFileEntry {
    path: string;
    size: number;
    binary: boolean;
  }
  interface ProjectFilesResponse {
    available: boolean;
    reason?: string;
    commitSha?: string;
    files?: ProjectFileEntry[];
  }

  releases
    .command("tree")
    .description("List every file in a release's captured project snapshot (GET /releases/:id/project-files)")
    .option("--app <slug>", "App slug (defaults to .beaconrc.json's appSlug)")
    .option("--channel <name>", "Channel name (defaults to .beaconrc.json's defaultChannel)")
    .requiredOption("--release <label>", "Release label")
    .option("--api-url <url>", "Dashboard API base URL (overrides stored config)")
    .action(async (opts: ReleaseSelectorOpts) => {
      const { client, release } = await resolveReleaseByLabel(opts);
      const result = await client.get<ProjectFilesResponse>(`/releases/${release.id}/project-files`);

      if (!result.available) {
        console.log(pc.dim(result.reason ?? "No project snapshot available for this release."));
        return;
      }

      console.log(pc.bold(`Release #${release.label}`) + pc.dim(` — commit ${result.commitSha!.slice(0, 7)}`));
      console.log(pc.dim(`${result.files!.length} file${result.files!.length === 1 ? "" : "s"}`));
      console.log();
      for (const file of result.files!) {
        const size = pc.dim(`(${formatBytes(file.size)})`);
        console.log(file.binary ? `${pc.dim(file.path)} ${size} ${pc.dim("binary")}` : `${file.path} ${size}`);
      }
    });

  releases
    .command("cat")
    .description("Print one file's content from a release's captured project snapshot (GET /releases/:id/project-files/content)")
    .option("--app <slug>", "App slug (defaults to .beaconrc.json's appSlug)")
    .option("--channel <name>", "Channel name (defaults to .beaconrc.json's defaultChannel)")
    .requiredOption("--release <label>", "Release label")
    .requiredOption("--path <path>", "File path within the project, exactly as shown by `beacon releases tree`")
    .option("--api-url <url>", "Dashboard API base URL (overrides stored config)")
    .action(async (opts: ReleaseSelectorOpts & { path: string }) => {
      const { client, release } = await resolveReleaseByLabel(opts);
      try {
        const result = await client.get<{ path: string; size: number; content: string }>(
          `/releases/${release.id}/project-files/content`,
          { path: opts.path },
        );
        process.stdout.write(result.content);
        if (!result.content.endsWith("\n")) console.log();
      } catch (err) {
        fail(err instanceof Error ? err.message : String(err));
      }
    });
}
