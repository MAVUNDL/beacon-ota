#!/usr/bin/env node
import { Command } from "commander";
import pc from "picocolors";
import { ApiError } from "./api.js";
import { registerAppsCommands } from "./commands/apps.js";
import { registerAuthCommands } from "./commands/auth.js";
import { registerChannelCommands } from "./commands/channels.js";
import { registerDatabaseCommands } from "./commands/database.js";
import { registerDeployCommand } from "./commands/deploy.js";
import { registerInitCommand } from "./commands/init.js";
import { registerKeygenCommand } from "./commands/keygen.js";
import { registerReleasesCommands } from "./commands/releases.js";
import { registerRollbackCommand } from "./commands/rollback.js";
import { registerRolloutCommand } from "./commands/rollout.js";
import { registerSetupCommands } from "./commands/setup.js";

const program = new Command();

program
  .name("beacon")
  .description("Beacon — self-hosted OTA updates for React Native. CLI for the dashboard API.")
  .version("0.1.0");

registerInitCommand(program);
registerSetupCommands(program);
registerAuthCommands(program);
registerAppsCommands(program);
registerChannelCommands(program);
registerDatabaseCommands(program);
registerDeployCommand(program);
registerRolloutCommand(program);
registerRollbackCommand(program);
registerReleasesCommands(program);
registerKeygenCommand(program);

program.parseAsync(process.argv).catch((err: unknown) => {
  if (err instanceof ApiError) {
    console.error(pc.red(`✖ ${err.message}`));
  } else if (err instanceof Error) {
    console.error(pc.red(`✖ ${err.message}`));
  } else {
    console.error(pc.red(`✖ ${String(err)}`));
  }
  process.exit(1);
});
