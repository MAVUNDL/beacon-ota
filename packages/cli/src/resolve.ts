import type { App, Channel, Release } from "@beacon/shared";
import type { ApiClient } from "./api.js";
import { fail } from "./context.js";

/** Resolves an app slug (flag or `.beaconrc.json`) to the full `App` via `GET /apps`. */
export async function resolveApp(client: ApiClient, slug: string | undefined): Promise<App> {
  if (!slug) {
    fail("Missing --app <slug> (or run `beacon init` to set a default appSlug for this directory).");
  }
  const { apps } = await client.get<{ apps: App[] }>("/apps");
  const app = apps.find((a) => a.slug === slug);
  if (!app) {
    fail(`No app found with slug "${slug}". Run \`beacon apps list\` to see available apps.`);
  }
  return app;
}

/** Resolves a channel name (flag or `.beaconrc.json`) to the full `Channel` via `GET /apps/:appId/channels`. */
export async function resolveChannel(client: ApiClient, appId: string, name: string | undefined): Promise<Channel> {
  if (!name) {
    fail("Missing --channel <name> (or run `beacon init` to set a default channel for this directory).");
  }
  const { channels } = await client.get<{ channels: Channel[] }>(`/apps/${appId}/channels`);
  const channel = channels.find((c) => c.name === name);
  if (!channel) {
    fail(`No channel named "${name}" for this app. Run \`beacon channel list --app <slug>\` to see available channels.`);
  }
  return channel;
}

/** Finds the current top active release in a channel — used by `rollback --app --channel`. */
export async function resolveTopActiveRelease(client: ApiClient, channelId: string): Promise<Release> {
  const { releases } = await client.get<{ releases: Release[] }>(`/channels/${channelId}/releases`, { limit: 50 });
  const active = releases.find((r) => r.status === "active");
  if (!active) {
    fail("No active release found in that channel — nothing to roll back.");
  }
  return active;
}
