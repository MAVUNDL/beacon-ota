import { Command } from "commander";
import pc from "picocolors";
import type { Release } from "@beacon/shared";
import { buildClient, fail } from "../context.js";
import { resolveApp, resolveChannel, resolveTopActiveRelease } from "../resolve.js";

interface RollbackOpts {
  release?: string;
  app?: string;
  channel?: string;
  apiUrl?: string;
}

export function registerRollbackCommand(program: Command): void {
  program
    .command("rollback")
    .description(
      "Roll back a release (POST /releases/:id/rollback). Pass --release directly, or --app/--channel " +
        "to roll back that channel's current top active release.",
    )
    .option("--release <releaseId>", "Release id to roll back")
    .option("--app <slug>", "App slug — used with --channel instead of --release")
    .option("--channel <name>", "Channel name — used with --app instead of --release")
    .option("--api-url <url>", "Dashboard API base URL (overrides stored config)")
    .action(async (opts: RollbackOpts) => {
      const { client, resolved } = buildClient({ apiUrl: opts.apiUrl, app: opts.app, channel: opts.channel });

      let releaseId = opts.release;
      if (!releaseId) {
        const app = await resolveApp(client, resolved.appSlug);
        const channel = await resolveChannel(client, app.id, resolved.defaultChannel);
        const active = await resolveTopActiveRelease(client, channel.id);
        releaseId = active.id;
      }

      const { release, recoveryRelease } = await client.post<{ release: Release; recoveryRelease: Release | null }>(
        `/releases/${releaseId}/rollback`,
      );
      console.log(pc.green(`✔ Rolled back release #${release.label} (status: ${release.status})`));
      if (recoveryRelease) {
        console.log(
          pc.green(
            `✔ Self-healed: release #${recoveryRelease.label} re-ships the last known-good bytes at ` +
              `${recoveryRelease.rolloutPercentage}% — devices already on #${release.label} will pick it up ` +
              "on their next check, no manual redeploy needed.",
          ),
        );
      } else {
        console.log(
          pc.dim(
            "No earlier active release to recover to (or its bundle is no longer in storage) — devices " +
              `already on #${release.label} will stay there until a new release is deployed.`,
          ),
        );
      }
    });
}
