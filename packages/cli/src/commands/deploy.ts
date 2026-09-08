import { Command } from "commander";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { basename } from "node:path";
import ora from "ora";
import pc from "picocolors";
import type { Release } from "@beacon/shared";
import { buildClient, fail } from "../context.js";
import { formatBytes, printKeyValue } from "../format.js";
import { resolveApp, resolveChannel } from "../resolve.js";

interface DeployOpts {
  app?: string;
  channel?: string;
  bundle: string;
  targetVersion: string;
  rollout: string;
  mandatory: boolean;
  description?: string;
  commit?: string;
  apiUrl?: string;
}

// Keep in lockstep with the server's own cap (packages/server/src/routes/releases.ts's
// MAX_SOURCE_PATCH_BYTES) — checking client-side too means a deploy never fails over this; an
// oversized local diff is just silently not attached, and the bundle-based Files/Changes tabs
// still work either way. 1 MB, not 512 KB: `--unified=FULL_FILE_CONTEXT_LINES` below means every
// changed file's *entire* content rides along (not just a few lines around each change), so this
// needs real headroom for a handful of normal-sized source files.
const MAX_SOURCE_PATCH_BYTES = 1024 * 1024;
const GIT_SHA_RE = /^[0-9a-f]{7,40}$/i;

// A git unified diff only includes a few lines of context around each change by default (same as
// `git diff`'s own default, and the same convention bundleDiff.ts's whole-bundle/Files views use)
// — but real feedback on this feature was that seeing just the changed section isn't enough to
// tell "does the rest of this file still make sense" without scrolling to a full file. Passing an
// effectively-unlimited context window makes git fold the *entire* file into one hunk, changes
// highlighted in place — exactly a normal file view, scrollable top to bottom, with the diff shown
// inline rather than hidden behind more context.
const FULL_FILE_CONTEXT_LINES = 100_000;

/** Best-effort `git rev-parse HEAD` in the current working directory — null (not an error) for
 *  anything that isn't a git checkout, since deploying without git history is entirely normal. */
function detectCommitSha(): string | null {
  try {
    const sha = execFileSync("git", ["rev-parse", "HEAD"], { cwd: process.cwd(), stdio: ["ignore", "pipe", "ignore"] })
      .toString()
      .trim();
    return GIT_SHA_RE.test(sha) ? sha : null;
  } catch {
    return null;
  }
}

/** Best-effort real source diff between two commits, straight from local git — no server, no
 *  hosted git provider API involved. Full-file context (see `FULL_FILE_CONTEXT_LINES`), so each
 *  changed file comes through as its complete, scrollable content with the actual edit
 *  highlighted in place, not just an isolated few-line snippet. Returns null (not an error)
 *  whenever the previous commit isn't available locally (a shallow CI clone commonly won't have
 *  it), the two commits are identical, or the resulting patch is too large to attach — deploy
 *  proceeds regardless either way; this is a bonus, never a requirement. */
function computeLocalSourceDiff(fromSha: string, toSha: string): string | null {
  if (fromSha === toSha) return null;
  try {
    const patch = execFileSync(
      "git",
      ["diff", `--unified=${FULL_FILE_CONTEXT_LINES}`, `${fromSha}..${toSha}`, "--"],
      {
        cwd: process.cwd(),
        stdio: ["ignore", "pipe", "ignore"],
        maxBuffer: MAX_SOURCE_PATCH_BYTES * 2,
      },
    ).toString("utf-8");
    if (!patch.trim() || patch.length > MAX_SOURCE_PATCH_BYTES) return null;
    return patch;
  } catch {
    return null; // previous commit not available locally, not a git repo, or git isn't installed
  }
}

export function registerDeployCommand(program: Command): void {
  program
    .command("deploy")
    .description(
      "Upload a new release to a channel. The server computes a binary diff against the previous " +
        "release, signs the bundle with the app's Ed25519 key, and stores it via the configured storage provider.",
    )
    .option("--app <slug>", "App slug (defaults to .beaconrc.json's appSlug)")
    .option("--channel <name>", "Channel name (defaults to .beaconrc.json's defaultChannel)")
    .requiredOption("--bundle <path>", "Path to the JS bundle file to upload")
    .option("--target-version <range>", 'Semver range this release targets, e.g. ">=1.2.0 <2.0.0"', "*")
    .option("--rollout <percentage>", "Initial rollout percentage (0-100)", "10")
    .option("--mandatory", "Mark this release as mandatory", false)
    .option("--description <text>", "Release notes / description")
    .option(
      "--commit <sha>",
      "Git commit this release was built from (defaults to `git rev-parse HEAD` in the current directory, best-effort)",
    )
    .option("--api-url <url>", "Dashboard API base URL (overrides stored config)")
    .action(async (opts: DeployOpts) => {
      const { client, resolved } = buildClient({ apiUrl: opts.apiUrl, app: opts.app, channel: opts.channel });

      if (!existsSync(opts.bundle)) fail(`Bundle file not found: ${opts.bundle}`);
      if (!statSync(opts.bundle).isFile()) fail(`Not a file: ${opts.bundle}`);

      const rolloutNum = Number(opts.rollout);
      if (!Number.isFinite(rolloutNum) || rolloutNum < 0 || rolloutNum > 100) {
        fail(`--rollout must be a number between 0 and 100 (got "${opts.rollout}")`);
      }

      const spinner = ora("Resolving app & channel").start();
      const app = await resolveApp(client, resolved.appSlug);
      const channel = await resolveChannel(client, app.id, resolved.defaultChannel);

      // Real source, not the bundle: best-effort, entirely local (no hosted git provider API, no
      // token) — see packages/server/src/lib/sourceDiff.ts for the full rationale. Diffed against
      // whatever commit the channel's current top release recorded, so the dashboard's "Source"
      // tab can show real file-by-file changes alongside the bundle diff.
      const commitSha = opts.commit ?? detectCommitSha();
      let sourcePatch: string | null = null;
      if (commitSha) {
        const { releases: topReleases } = await client.get<{ releases: Release[] }>(`/channels/${channel.id}/releases`, {
          limit: 1,
        });
        const previousCommitSha = topReleases[0]?.commitSha ?? null;
        if (previousCommitSha) sourcePatch = computeLocalSourceDiff(previousCommitSha, commitSha);
      }

      const fileName = basename(opts.bundle);
      spinner.text = `Uploading ${fileName} to ${app.slug}/${channel.name}`;

      const bundleBuf = readFileSync(opts.bundle);
      const form = new FormData();
      form.append("bundle", new File([bundleBuf], fileName, { type: "application/javascript" }));
      form.append("targetAppVersion", opts.targetVersion);
      form.append("rolloutPercentage", String(rolloutNum));
      if (opts.mandatory) form.append("isMandatory", "true");
      if (opts.description) form.append("description", opts.description);
      if (commitSha) form.append("commitSha", commitSha);
      if (sourcePatch) form.append("sourcePatch", sourcePatch);

      try {
        const { release } = await client.postForm<{ release: Release }>(`/channels/${channel.id}/releases`, form);
        spinner.succeed(`Deployed release #${release.label} to ${app.slug}/${channel.name}`);
        printReleaseSummary(release);
        if (commitSha) {
          console.log(
            pc.dim(
              sourcePatch
                ? `Captured a real source diff from commit ${commitSha.slice(0, 7)} — see the dashboard's "Source" tab or \`beacon releases source\`.`
                : `Recorded commit ${commitSha.slice(0, 7)} (no source diff attached — no previous commit to compare against, or it wasn't available locally).`,
            ),
          );
        }
      } catch (err) {
        spinner.fail("Deploy failed");
        fail(err instanceof Error ? err.message : String(err));
      }
    });
}

function printReleaseSummary(release: Release): void {
  const savingsPct =
    release.diffSize != null && release.bundleSize > 0
      ? (100 * (1 - release.diffSize / release.bundleSize)).toFixed(1)
      : null;

  printKeyValue({
    id: release.id,
    label: `#${release.label}`,
    status: release.status,
    targetAppVersion: release.targetAppVersion,
    mandatory: release.isMandatory ? "yes" : "no",
    rollout: `${release.rolloutPercentage}%`,
    bundleSize: formatBytes(release.bundleSize),
    diff:
      release.diffSize != null
        ? `${formatBytes(release.diffSize)} (${savingsPct}% smaller than shipping the full bundle)`
        : pc.dim("none (first release in this channel, or diff wasn't smaller)"),
    signed: release.signature ? pc.green("yes") : pc.yellow("no — this app has no signing key"),
  });
}
