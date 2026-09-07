import { Command } from "commander";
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
  apiUrl?: string;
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

      const fileName = basename(opts.bundle);
      spinner.text = `Uploading ${fileName} to ${app.slug}/${channel.name}`;

      const bundleBuf = readFileSync(opts.bundle);
      const form = new FormData();
      form.append("bundle", new File([bundleBuf], fileName, { type: "application/javascript" }));
      form.append("targetAppVersion", opts.targetVersion);
      form.append("rolloutPercentage", String(rolloutNum));
      if (opts.mandatory) form.append("isMandatory", "true");
      if (opts.description) form.append("description", opts.description);

      try {
        const { release } = await client.postForm<{ release: Release }>(`/channels/${channel.id}/releases`, form);
        spinner.succeed(`Deployed release #${release.label} to ${app.slug}/${channel.name}`);
        printReleaseSummary(release);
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
