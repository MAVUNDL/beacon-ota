import pc from "picocolors";
import { ApiClient } from "./api.js";
import { resolveConfig, type ResolvedConfig } from "./config.js";

export interface CommandFlags {
  apiUrl?: string;
  app?: string;
  channel?: string;
}

export interface Context {
  client: ApiClient;
  resolved: ResolvedConfig;
}

/** Prints a red `✖ message` and exits the process with a non-zero status. */
export function fail(message: string): never {
  console.error(pc.red(`✖ ${message}`));
  process.exit(1);
}

/**
 * Builds an `ApiClient` from the layered config (CLI flags > `.beaconrc.json` > `~/.beacon/config.json`).
 * By default this requires a stored session token (from `beacon login`) and exits with a friendly
 * error if one isn't present — pass `requireAuth: false` for commands that work while logged out.
 */
export function buildClient(flags: CommandFlags = {}, options: { requireAuth?: boolean } = {}): Context {
  const requireAuth = options.requireAuth ?? true;
  const resolved = resolveConfig({ apiUrl: flags.apiUrl, appSlug: flags.app, channel: flags.channel });
  if (requireAuth && !resolved.token) {
    fail("Not logged in. Run `beacon login` first.");
  }
  const client = new ApiClient({ apiUrl: resolved.apiUrl, token: resolved.token });
  return { client, resolved };
}
