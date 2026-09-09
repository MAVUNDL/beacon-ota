import { Command } from "commander";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { basename } from "node:path";
import ora from "ora";
import pc from "picocolors";
import type { Release } from "@beacon/shared";
import { ApiError } from "../api.js";
import { buildClient, fail } from "../context.js";
import { formatBytes, printKeyValue } from "../format.js";
import { resolveApp, resolveChannel } from "../resolve.js";

interface DeployOpts {
  app?: string;
  channel?: string;
  channelId?: string;
  bundle: string;
  targetVersion: string;
  rollout: string;
  mandatory: boolean;
  description?: string;
  commit?: string;
  allowSecrets: boolean;
  activateAt?: string;
  apiUrl?: string;
  token?: string;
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

/** Best-effort `HEAD`'s commit subject line — used as `--description`'s default so a CI/CD
 *  pipeline gets a real, meaningful release note ("Fix banner color on Android") for free instead
 *  of an empty one, the same reason a real CI/CD workflow would otherwise pipe `git log -1
 *  --pretty=format:%s` into a release-notes flag by hand. Null (not an error) for anything that
 *  isn't a git checkout. */
function detectCommitSubject(): string | null {
  try {
    const subject = execFileSync("git", ["log", "-1", "--pretty=format:%s"], {
      cwd: process.cwd(),
      stdio: ["ignore", "pipe", "ignore"],
    })
      .toString()
      .trim();
    return subject || null;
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

interface ProjectFile {
  path: string;
  size: number;
  binary: boolean;
  content: string | null;
}

// 3 MB — a real RN app's source tree (git-tracked files only: no node_modules, since git never
// tracks that) is normally a few hundred KB to low single-digit MB; generous headroom without
// letting a truly huge monorepo checkout bloat every future fetch of this release.
const MAX_PROJECT_FILES_BYTES = 3 * 1024 * 1024;

/** Parses `git cat-file --batch`'s output for a sequence of requested blobs, in the same order
 *  they were requested (git guarantees response order matches request order). Works on the raw
 *  `Buffer`, not a decoded string, since a batch of arbitrary repo files can include binary
 *  content that isn't valid UTF-8 — decoding only happens per-file, after the binary check. */
function parseCatFileBatch(output: Buffer, paths: string[]): ProjectFile[] {
  const results: ProjectFile[] = [];
  let offset = 0;
  for (const path of paths) {
    const headerEnd = output.indexOf(0x0a, offset);
    if (headerEnd === -1) break; // truncated output — stop rather than guess
    const header = output.subarray(offset, headerEnd).toString("utf-8");
    offset = headerEnd + 1;

    if (header.endsWith(" missing")) continue; // shouldn't happen — ls-tree just gave us this path

    const match = header.match(/^[0-9a-f]+ blob (\d+)$/);
    if (!match) break; // unexpected format — bail out entirely rather than risk misreading offsets

    const size = Number(match[1]);
    const content = output.subarray(offset, offset + size);
    offset += size + 1; // skip the trailing newline git-cat-file always appends after content

    const binary = content.includes(0); // a null byte never appears in genuine UTF-8 source text
    results.push({ path, size, binary, content: binary ? null : content.toString("utf-8") });
  }
  return results;
}

/** Best-effort full snapshot of every git-tracked file at a commit — real file paths, real
 *  content, not just what changed (that's `computeLocalSourceDiff` above). Powers the dashboard's
 *  "Project Files" tab / `beacon releases tree`+`cat`: the actual project, browsable, the way
 *  GitHub's own "Code" tab lets you browse a repo at a specific commit. Same reasoning as the
 *  source diff for why this is captured locally by the CLI rather than fetched from a hosted git
 *  provider: no token, no outbound call, works with any git host or none.
 *
 *  One `git cat-file --batch` call reads every blob in a single subprocess round-trip rather than
 *  spawning one `git show` per file, which matters once a project has more than a handful of
 *  files. Binary files (images, fonts) are listed by path and size but never have their content
 *  read into memory or uploaded — only genuine text matters for "browse the source". Returns null
 *  (not an error) for anything that isn't a git checkout, or when the whole snapshot would exceed
 *  `MAX_PROJECT_FILES_BYTES` — this is a bonus, and deploy always proceeds regardless. */
function computeProjectFilesSnapshot(commitSha: string): ProjectFile[] | null {
  try {
    const treeOutput = execFileSync("git", ["ls-tree", "-r", "--name-only", commitSha], {
      cwd: process.cwd(),
      stdio: ["ignore", "pipe", "ignore"],
      maxBuffer: 10 * 1024 * 1024,
    }).toString("utf-8");
    const paths = treeOutput.split("\n").map((p) => p.trim()).filter(Boolean);
    if (paths.length === 0) return null;

    const batchInput = paths.map((p) => `${commitSha}:${p}`).join("\n") + "\n";
    const result = spawnSync("git", ["cat-file", "--batch"], {
      cwd: process.cwd(),
      input: batchInput,
      maxBuffer: MAX_PROJECT_FILES_BYTES * 2,
    });
    if (result.error || result.status !== 0 || !result.stdout) return null;

    const files = parseCatFileBatch(result.stdout, paths);
    const totalTextBytes = files.reduce((sum, f) => sum + (f.content?.length ?? 0), 0);
    if (totalTextBytes > MAX_PROJECT_FILES_BYTES) return null; // all-or-nothing, same as the source diff's own cap

    return files;
  } catch {
    return null; // not a git repo, git isn't installed, or the commit isn't available locally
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
    .option(
      "--channel-id <uuid>",
      "Channel id to deploy to directly, skipping the app/channel slug lookup. Required when " +
        "authenticating with a CI deploy key (--token/BEACON_API_TOKEN) instead of `beacon login` — " +
        "a CI key can create releases but can't list apps/channels, so it needs to already know the " +
        "target channel's id (run `beacon channel list --app <slug>` once while logged in to get it, " +
        "then store it alongside the CI token as a pipeline secret/variable).",
    )
    .requiredOption("--bundle <path>", "Path to the JS bundle file to upload")
    .option("--target-version <range>", 'Semver range this release targets, e.g. ">=1.2.0 <2.0.0"', "*")
    .option("--rollout <percentage>", "Initial rollout percentage (0-100)", "10")
    .option("--mandatory", "Mark this release as mandatory", false)
    .option("--description <text>", "Release notes / description (defaults to HEAD's commit subject line, if this is a git checkout)")
    .option(
      "--commit <sha>",
      "Git commit this release was built from (defaults to `git rev-parse HEAD` in the current directory, best-effort)",
    )
    .option(
      "--allow-secrets",
      "Deploy anyway if the bundle scan finds a high-severity possible secret (see the scan's own findings before using this)",
      false,
    )
    .option(
      "--activate-at <iso-datetime>",
      "Upload now, but don't go live until this time (ISO 8601, e.g. 2026-01-01T09:00:00Z) — invisible to devices until then, same as a pending approval",
    )
    .option("--api-url <url>", "Dashboard API base URL (overrides stored config)")
    .option("--token <token>", "CI deploy key (overrides BEACON_API_TOKEN and any stored `beacon login` session)")
    .action(async (opts: DeployOpts) => {
      const { client, resolved } = buildClient({ apiUrl: opts.apiUrl, app: opts.app, channel: opts.channel, token: opts.token });

      if (!existsSync(opts.bundle)) fail(`Bundle file not found: ${opts.bundle}`);
      if (!statSync(opts.bundle).isFile()) fail(`Not a file: ${opts.bundle}`);

      const rolloutNum = Number(opts.rollout);
      if (!Number.isFinite(rolloutNum) || rolloutNum < 0 || rolloutNum > 100) {
        fail(`--rollout must be a number between 0 and 100 (got "${opts.rollout}")`);
      }

      let activateAtIso: string | undefined;
      if (opts.activateAt) {
        const parsed = new Date(opts.activateAt);
        if (Number.isNaN(parsed.getTime())) fail(`--activate-at must be a valid ISO 8601 date/time (got "${opts.activateAt}")`);
        activateAtIso = parsed.toISOString();
      }

      const spinner = ora("Resolving app & channel").start();
      // A CI deploy key (unlike a real dashboard session) can create releases but can't list
      // apps/channels — see auth.ts's `requireSessionOrCiKey` doc comment for why that's a
      // deliberate boundary, not an oversight. `--channel-id` skips both lookups entirely for
      // exactly that case; a human running this with a real login never needs it.
      const appLabel = opts.app ?? "(app)";
      const channelLabel = opts.channelId ? opts.channelId : (resolved.defaultChannel ?? "(channel)");
      let channelId: string;
      if (opts.channelId) {
        channelId = opts.channelId;
      } else {
        const app = await resolveApp(client, resolved.appSlug);
        const channel = await resolveChannel(client, app.id, resolved.defaultChannel);
        channelId = channel.id;
      }

      // Real source, not the bundle: best-effort, entirely local (no hosted git provider API, no
      // token) — see packages/server/src/lib/sourceDiff.ts for the full rationale. Diffed against
      // the most recent *diffable* commit recorded in this channel's history, not just whatever
      // the single immediately-preceding release happens to have. That distinction matters: a
      // release deployed via the dashboard's upload dialog, from a non-git directory, or before
      // this feature existed has no commitSha at all — checking only the very last release used to
      // mean one such gap permanently broke every Source diff after it, even with the real git
      // history fully intact. Walking back through recent releases (skipping any without a usable
      // commit) makes this robust to that gap instead of just failing on it.
      const commitSha = opts.commit ?? detectCommitSha();
      let sourcePatch: string | null = null;
      if (commitSha) {
        const { releases: recentReleases } = await client.get<{ releases: Release[] }>(`/channels/${channelId}/releases`, {
          limit: 20,
        });
        for (const candidate of recentReleases) {
          if (!candidate.commitSha || candidate.commitSha === commitSha) continue;
          const patch = computeLocalSourceDiff(candidate.commitSha, commitSha);
          if (patch) {
            sourcePatch = patch;
            break;
          }
        }
      }

      // The whole project, not just what changed — see computeProjectFilesSnapshot's doc comment.
      // Independent of sourcePatch above: this attaches even for a release with no previous
      // commit to diff against (e.g. the very first deploy), since "browse the project" doesn't
      // need a comparison the way a diff does.
      const projectFiles = commitSha ? computeProjectFilesSnapshot(commitSha) : null;
      const projectFilesJson = projectFiles ? JSON.stringify(projectFiles) : null;

      const fileName = basename(opts.bundle);
      spinner.text = `Uploading ${fileName} to ${appLabel}/${channelLabel}`;

      const bundleBuf = readFileSync(opts.bundle);
      const form = new FormData();
      form.append("bundle", new File([bundleBuf], fileName, { type: "application/javascript" }));
      form.append("targetAppVersion", opts.targetVersion);
      form.append("rolloutPercentage", String(rolloutNum));
      if (opts.mandatory) form.append("isMandatory", "true");
      const description = opts.description ?? detectCommitSubject() ?? undefined;
      if (description) form.append("description", description);
      if (commitSha) form.append("commitSha", commitSha);
      if (sourcePatch) form.append("sourcePatch", sourcePatch);
      if (projectFilesJson) form.append("projectFiles", projectFilesJson);
      if (opts.allowSecrets) form.append("ignoreSecretWarnings", "true");
      if (activateAtIso) form.append("activateAt", activateAtIso);

      try {
        const { release } = await client.postForm<{ release: Release }>(`/channels/${channelId}/releases`, form);
        spinner.succeed(`Deployed release #${release.label} to ${appLabel}/${channelLabel}`);
        printReleaseSummary(release);
        if (release.secretScanFindings && release.secretScanFindings.length > 0) {
          console.log(pc.yellow(`⚠ ${release.secretScanFindings.length} possible secret(s) found in this bundle:`));
          for (const finding of release.secretScanFindings) {
            const severity = finding.severity === "high" ? pc.red("[high]") : pc.yellow("[medium]");
            console.log(pc.yellow(`  ${severity} ${finding.kind}: ${finding.redacted}`));
          }
        }
        if (release.status === "scheduled" && release.scheduledActivationAt) {
          console.log(pc.cyan(`⏱ Scheduled — goes live automatically at ${new Date(release.scheduledActivationAt).toLocaleString()}.`));
        } else if (release.status === "pending_approval" && opts.activateAt) {
          console.log(pc.dim(`Also awaiting approval — once approved, it'll wait for ${new Date(activateAtIso!).toLocaleString()} before going live.`));
        }
        if (commitSha) {
          console.log(
            pc.dim(
              sourcePatch
                ? `Captured a real source diff from commit ${commitSha.slice(0, 7)} — see the dashboard's "Source" tab or \`beacon releases source\`.`
                : `Recorded commit ${commitSha.slice(0, 7)} (no source diff attached — no previous commit to compare against, or it wasn't available locally).`,
            ),
          );
          console.log(
            pc.dim(
              projectFiles
                ? `Captured the full project (${projectFiles.length} files) — see the dashboard's "Project Files" tab or \`beacon releases tree\`.`
                : `Project Files not attached (checkout too large, or the commit wasn't available locally).`,
            ),
          );
        }
      } catch (err) {
        spinner.fail("Deploy failed");
        if (err instanceof ApiError && err.status === 422 && isSecretFindingsBody(err.body)) {
          console.log(pc.red("Possible secrets found in this bundle — deploy blocked:"));
          for (const finding of err.body.findings) {
            const severity = finding.severity === "high" ? pc.red("[high]") : pc.yellow("[medium]");
            console.log(`  ${severity} ${finding.kind}: ${finding.redacted}`);
          }
          console.log(pc.dim("If these are safe to ship, retry with --allow-secrets."));
          process.exit(1);
        }
        fail(err instanceof Error ? err.message : String(err));
      }
    });
}

interface SecretFindingsBody {
  findings: { kind: string; severity: "high" | "medium"; redacted: string }[];
}

function isSecretFindingsBody(body: unknown): body is SecretFindingsBody {
  return typeof body === "object" && body !== null && Array.isArray((body as { findings?: unknown }).findings);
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
