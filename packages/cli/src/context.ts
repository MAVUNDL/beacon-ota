import pc from "picocolors";
import { ApiClient } from "./api.js";
import { resolveConfig, type ResolvedConfig } from "./config.js";

export interface CommandFlags {
  apiUrl?: string;
  app?: string;
  channel?: string;
  // A CI-scoped deploy key (or, in principle, any bearer token), overriding whatever
  // `beacon login` stored — see config.ts's `resolveConfig()` doc comment. Normally comes from
  // `BEACON_API_TOKEN` rather than this flag directly; the flag exists mainly so a command can
  // document `--token` in its own `--help` output.
  token?: string;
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
 * Builds an `ApiClient` from the layered config (CLI flags > `BEACON_API_TOKEN` env var >
 * `.beaconrc.json` > `~/.beacon/config.json`). By default this requires *some* token — either a
 * real `beacon login` session or a CI deploy key via `BEACON_API_TOKEN` — and exits with a
 * friendly error if neither is present; pass `requireAuth: false` for commands that work while
 * logged out.
 */
export function buildClient(flags: CommandFlags = {}, options: { requireAuth?: boolean } = {}): Context {
  const requireAuth = options.requireAuth ?? true;
  const resolved = resolveConfig({ apiUrl: flags.apiUrl, appSlug: flags.app, channel: flags.channel, token: flags.token });
  if (requireAuth && !resolved.token) {
    fail("Not logged in. Run `beacon login`, or set BEACON_API_TOKEN to a CI deploy key.");
  }
  const client = new ApiClient({ apiUrl: resolved.apiUrl, token: resolved.token });
  return { client, resolved };
}
