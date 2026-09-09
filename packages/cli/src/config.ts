import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync, chmodSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** Default dashboard API base URL, used when nothing else has been configured. */
export const DEFAULT_API_URL = "http://localhost:4000/api/v1";

/** Shape of `~/.beacon/config.json`, written by `beacon login`. */
export interface GlobalConfig {
  apiUrl?: string;
  token?: string;
}

/** Shape of `.beaconrc.json` in a project directory, written by `beacon init`. */
export interface ProjectConfig {
  appSlug?: string;
  defaultChannel?: string;
}

const GLOBAL_CONFIG_DIR = join(homedir(), ".beacon");
const GLOBAL_CONFIG_PATH = join(GLOBAL_CONFIG_DIR, "config.json");
export const PROJECT_CONFIG_FILENAME = ".beaconrc.json";

export function globalConfigPath(): string {
  return GLOBAL_CONFIG_PATH;
}

export function readGlobalConfig(): GlobalConfig {
  if (!existsSync(GLOBAL_CONFIG_PATH)) return {};
  try {
    return JSON.parse(readFileSync(GLOBAL_CONFIG_PATH, "utf8")) as GlobalConfig;
  } catch {
    return {};
  }
}

/** Writes `~/.beacon/config.json`, restricting permissions to the owner (mode 0600). */
export function writeGlobalConfig(config: GlobalConfig): void {
  if (!existsSync(GLOBAL_CONFIG_DIR)) mkdirSync(GLOBAL_CONFIG_DIR, { recursive: true });
  writeFileSync(GLOBAL_CONFIG_PATH, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  try {
    // Belt-and-suspenders: writeFileSync's `mode` only applies to newly created files, so an
    // existing config.json from a previous login keeps its old permissions unless we chmod too.
    chmodSync(GLOBAL_CONFIG_PATH, 0o600);
  } catch {
    // Best-effort — some filesystems (e.g. Windows/FAT) don't support POSIX permission bits.
  }
}

export function clearGlobalConfig(): void {
  if (existsSync(GLOBAL_CONFIG_PATH)) unlinkSync(GLOBAL_CONFIG_PATH);
}

export function readProjectConfig(cwd: string = process.cwd()): ProjectConfig | null {
  const path = join(cwd, PROJECT_CONFIG_FILENAME);
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, "utf8")) as ProjectConfig;
  } catch {
    return null;
  }
}

export function writeProjectConfig(config: ProjectConfig, cwd: string = process.cwd()): void {
  const path = join(cwd, PROJECT_CONFIG_FILENAME);
  writeFileSync(path, `${JSON.stringify(config, null, 2)}\n`, "utf8");
}

export function projectConfigPath(cwd: string = process.cwd()): string {
  return join(cwd, PROJECT_CONFIG_FILENAME);
}

/** Effective, fully-layered config for one CLI invocation. */
export interface ResolvedConfig {
  apiUrl: string;
  token?: string;
  appSlug?: string;
  defaultChannel?: string;
}

export interface ResolveConfigFlags {
  apiUrl?: string;
  appSlug?: string;
  channel?: string;
  token?: string;
}

/**
 * Layers config sources as documented in the CLI's README: CLI flags > `BEACON_API_TOKEN` env var
 * > `.beaconrc.json` (cwd) > `~/.beacon/config.json` > hardcoded defaults. `apiUrl`/`token` only
 * ever live in the global config by default (set by an interactive `beacon login`);
 * `appSlug`/`defaultChannel` only ever live in the project config (set by `beacon init`) — each
 * field simply falls through the layers where it can exist.
 *
 * The env var (and `--token` flag, threaded through by whichever command declares it) exist
 * specifically for CI/CD: a pipeline has no interactive terminal to run `beacon login` in, and
 * shouldn't have a human's own session token baked into it anyway — a `scope: "ci"` deploy key
 * (Settings > API keys, or `beacon apps api-keys create --scope ci`) goes here instead, read from
 * a secret the pipeline injects as an environment variable. Checked *before* the global config
 * file so a CI environment that happens to share a filesystem with a human's `~/.beacon/config.json`
 * (a self-hosted runner, say) still uses the pipeline's own credential, not whoever last ran
 * `beacon login` on that machine.
 */
export function resolveConfig(flags: ResolveConfigFlags = {}): ResolvedConfig {
  const project = readProjectConfig() ?? {};
  const global = readGlobalConfig();
  return {
    apiUrl: flags.apiUrl ?? global.apiUrl ?? DEFAULT_API_URL,
    token: flags.token ?? process.env.BEACON_API_TOKEN ?? global.token,
    appSlug: flags.appSlug ?? project.appSlug,
    defaultChannel: flags.channel ?? project.defaultChannel,
  };
}
