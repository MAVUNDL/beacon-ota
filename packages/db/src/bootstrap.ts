import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import type { DbDriver } from "./systemClient.js";

/**
 * Where the Bundling DB's connection gets persisted once an operator completes the setup wizard
 * (or `beacon setup connect`) — the thing that makes "connect a database for release data" on a
 * brand new install survive a restart without needing `BEACON_BUNDLING_DATABASE_URL` hand-edited
 * into `.env` first. Only ever describes the Bundling DB — the System DB is boot-time env vars
 * only (see `systemClient.ts`), nothing about it needs to be operator-configurable at runtime.
 *
 * Same trust boundary as `.env` today: whoever can read files on this host could already read
 * `DATABASE_URL` out of `.env`, so this file is plaintext too, not vault-encrypted — the vault
 * (`credentials` table, in the *System* DB) can't be used here because writing to it requires a
 * System DB that's already migrated, which is a separate concern from whether a Bundling DB has
 * been connected yet.
 */
export interface BootstrapDbConfig {
  driver: DbDriver;
  connectionString?: string; // postgres/mysql
  sqlitePath?: string; // sqlite
}

function bootstrapConfigPath(): string {
  return process.env.BEACON_BUNDLING_CONFIG_PATH ?? "./.beacon/bundling-config.json";
}

export function readBootstrapConfig(): BootstrapDbConfig | null {
  const path = bootstrapConfigPath();
  if (!existsSync(path)) return null;
  try {
    const raw = readFileSync(path, "utf8");
    const parsed = JSON.parse(raw) as Partial<BootstrapDbConfig>;
    if (parsed.driver !== "postgres" && parsed.driver !== "mysql" && parsed.driver !== "sqlite") return null;
    return parsed as BootstrapDbConfig;
  } catch {
    // Corrupt or unreadable — treat as "no bootstrap config" rather than crashing the whole
    // server; the boot probe falls through to env defaults and, if those don't work either,
    // land in setup mode, which is the honest state here anyway.
    return null;
  }
}

export function writeBootstrapConfig(config: BootstrapDbConfig): void {
  const path = bootstrapConfigPath();
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(config, null, 2), "utf8");
}
