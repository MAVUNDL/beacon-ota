import { Command } from "commander";
import pc from "picocolors";
import type { Release } from "@beacon/shared";
import { buildClient, fail } from "../context.js";

interface RolloutSetOpts {
  release: string;
  percentage: string;
  apiUrl?: string;
}

export function registerRolloutCommand(program: Command): void {
  const rollout = program.command("rollout").description("Manage a release's rollout percentage");

  rollout
    .command("set")
    .description("Update a release's rollout percentage (PATCH /releases/:id)")
    .requiredOption("--release <releaseId>", "Release id")
    .requiredOption("--percentage <percentage>", "New rollout percentage (0-100)")
    .option("--api-url <url>", "Dashboard API base URL (overrides stored config)")
    .action(async (opts: RolloutSetOpts) => {
      const { client } = buildClient({ apiUrl: opts.apiUrl });

      const pct = Number(opts.percentage);
      if (!Number.isInteger(pct) || pct < 0 || pct > 100) {
        fail(`--percentage must be an integer between 0 and 100 (got "${opts.percentage}")`);
      }

      const { release } = await client.patch<{ release: Release }>(`/releases/${opts.release}`, {
        rolloutPercentage: pct,
      });
      console.log(pc.green(`✔ Release #${release.label} rollout set to ${release.rolloutPercentage}%`));
    });
}
