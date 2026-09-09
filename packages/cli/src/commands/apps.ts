import { Command, Option } from "commander";
import pc from "picocolors";
import type { App, ApiKey, ApiKeyScope } from "@beacon/shared";
import { buildClient, fail } from "../context.js";
import { printKeyValue, printTable } from "../format.js";
import { resolveApp } from "../resolve.js";

interface AppMember {
  id: string;
  appId: string;
  userId: string;
  role: "owner" | "admin" | "member";
  name: string;
  email: string;
  createdAt: string;
}

interface CreateAppOpts {
  name: string;
  slug: string;
  platform: "ios" | "android" | "both";
  bundleId: string;
  apiUrl?: string;
}

interface ListAppsOpts {
  apiUrl?: string;
}

export function registerAppsCommands(program: Command): void {
  const apps = program.command("apps").description("Manage apps");

  apps
    .command("create")
    .description(
      "Create a new app. The server seeds production/staging channels and generates an Ed25519 " +
        "signing keypair automatically — the private key is stored encrypted server-side and never returned here.",
    )
    .requiredOption("--name <name>", "Human-readable app name")
    .requiredOption("--slug <slug>", "URL-safe unique slug (lowercase letters, numbers, hyphens)")
    .addOption(new Option("--platform <platform>", "Target platform").choices(["ios", "android", "both"]).makeOptionMandatory())
    .requiredOption("--bundle-id <bundleId>", "Native bundle identifier (iOS bundle id / Android applicationId)")
    .option("--api-url <url>", "Dashboard API base URL (overrides stored config)")
    .action(async (opts: CreateAppOpts) => {
      const { client } = buildClient({ apiUrl: opts.apiUrl });
      const { app } = await client.post<{ app: App }>("/apps", {
        name: opts.name,
        slug: opts.slug,
        platform: opts.platform,
        bundleId: opts.bundleId,
      });
      console.log(pc.green(`✔ Created app "${app.name}" (${app.slug})`));
      printKeyValue({
        id: app.id,
        slug: app.slug,
        platform: app.platform,
        bundleId: app.bundleId,
        signingPublicKey: app.signingPublicKey ? pc.dim("generated (stored server-side)") : pc.dim("none"),
      });
    });

  apps
    .command("list")
    .description("List apps in your org (GET /apps)")
    .option("--api-url <url>", "Dashboard API base URL (overrides stored config)")
    .action(async (opts: ListAppsOpts) => {
      const { client } = buildClient({ apiUrl: opts.apiUrl });
      const { apps: rows } = await client.get<{ apps: App[] }>("/apps");
      if (rows.length === 0) {
        console.log(pc.dim("No apps yet. Create one with `beacon apps create`."));
        return;
      }
      printTable(
        ["SLUG", "NAME", "PLATFORM", "BUNDLE ID", "CREATED"],
        rows.map((a) => [a.slug, a.name, a.platform, a.bundleId, new Date(a.createdAt).toLocaleString()]),
      );
    });

  // -------------------------------------------------------------------------------------------
  // Per-app members — additive to a user's org-wide role (`orgs invite` creates the account
  // itself; these commands only grant/revoke that already-existing org member's access to one
  // specific app). See packages/db/src/schema.ts's `appMembers` comment.
  // -------------------------------------------------------------------------------------------
  const members = apps.command("members").description("Manage per-app collaborator roles");

  members
    .command("list")
    .description("List an app's members (GET /apps/:appId/members)")
    .requiredOption("--app <slug>", "App slug")
    .option("--api-url <url>", "Dashboard API base URL (overrides stored config)")
    .action(async (opts: { app: string; apiUrl?: string }) => {
      const { client } = buildClient({ apiUrl: opts.apiUrl, app: opts.app });
      const app = await resolveApp(client, opts.app);
      const { members: rows } = await client.get<{ members: AppMember[] }>(`/apps/${app.id}/members`);
      if (rows.length === 0) {
        console.log(pc.dim(`No members added to ${app.slug} yet — everyone in the org's default role applies.`));
        return;
      }
      printTable(
        ["NAME", "EMAIL", "ROLE", "ADDED"],
        rows.map((m) => [m.name, m.email, m.role, new Date(m.createdAt).toLocaleString()]),
      );
    });

  members
    .command("add")
    .description("Grant an existing org member a role on this specific app (POST /apps/:appId/members)")
    .requiredOption("--app <slug>", "App slug")
    .requiredOption("--user-id <uuid>", "Target user's id (see `beacon orgs members` — not yet a CLI command; use the dashboard or GET /orgs/me)")
    .addOption(new Option("--role <role>", "Role to grant on this app").choices(["owner", "admin", "member"]).default("member"))
    .option("--api-url <url>", "Dashboard API base URL (overrides stored config)")
    .action(async (opts: { app: string; userId: string; role: "owner" | "admin" | "member"; apiUrl?: string }) => {
      const { client } = buildClient({ apiUrl: opts.apiUrl, app: opts.app });
      const app = await resolveApp(client, opts.app);
      try {
        const { member } = await client.post<{ member: AppMember }>(`/apps/${app.id}/members`, {
          userId: opts.userId,
          role: opts.role,
        });
        console.log(pc.green(`✔ Added ${member.name} (${member.email}) to ${app.slug} as ${member.role}`));
      } catch (err) {
        fail(err instanceof Error ? err.message : String(err));
      }
    });

  members
    .command("remove")
    .description("Revoke a member's access to this specific app (DELETE /apps/:appId/members/:userId)")
    .requiredOption("--app <slug>", "App slug")
    .requiredOption("--user-id <uuid>", "Target user's id")
    .option("--api-url <url>", "Dashboard API base URL (overrides stored config)")
    .action(async (opts: { app: string; userId: string; apiUrl?: string }) => {
      const { client } = buildClient({ apiUrl: opts.apiUrl, app: opts.app });
      const app = await resolveApp(client, opts.app);
      try {
        await client.delete(`/apps/${app.id}/members/${opts.userId}`);
        console.log(pc.green(`✔ Removed member from ${app.slug}`));
      } catch (err) {
        fail(err instanceof Error ? err.message : String(err));
      }
    });

  // -------------------------------------------------------------------------------------------
  // API keys — "device" (the RN SDK's check-for-update/report-status; the only kind until CI/CD
  // support) and "ci" (a pipeline's non-interactive `beacon deploy` — see auth.ts's
  // `requireSessionOrCiKey` on the server and this CLI's `BEACON_API_TOKEN`/`--token` support).
  // Mounted at `/apps/:appId/api-keys` on the server but scoped by orgId, not appId, underneath
  // (see apps.ts's own doc comment there) — any real app slug in this org works as the path
  // placeholder, so this command still asks for `--app` purely to resolve one to anchor the URL.
  // -------------------------------------------------------------------------------------------
  const apiKeys = apps.command("api-keys").description("Manage device and CI/CD API keys");

  apiKeys
    .command("list")
    .description("List this org's API keys (GET /apps/:appId/api-keys)")
    .requiredOption("--app <slug>", "Any app slug in this org — keys are org-scoped, not per-app")
    .option("--api-url <url>", "Dashboard API base URL (overrides stored config)")
    .action(async (opts: { app: string; apiUrl?: string }) => {
      const { client } = buildClient({ apiUrl: opts.apiUrl, app: opts.app });
      const resolvedApp = await resolveApp(client, opts.app);
      const { apiKeys: rows } = await client.get<{ apiKeys: ApiKey[] }>(`/apps/${resolvedApp.id}/api-keys`);
      if (rows.length === 0) {
        console.log(pc.dim("No API keys yet. Create one with `beacon apps api-keys create`."));
        return;
      }
      printTable(
        ["NAME", "SCOPE", "PREFIX", "CREATED", "STATUS"],
        rows.map((k) => [
          k.name,
          k.scope,
          `${k.keyPrefix}…`,
          new Date(k.createdAt).toLocaleString(),
          k.revokedAt ? pc.red("revoked") : pc.green("active"),
        ]),
      );
    });

  apiKeys
    .command("create")
    .description("Create a new API key — the full key is shown once, right after creation (POST /apps/:appId/api-keys)")
    .requiredOption("--app <slug>", "Any app slug in this org — keys are org-scoped, not per-app")
    .requiredOption("--name <name>", "A name to recognize this key by later")
    .addOption(
      new Option("--scope <scope>", "device (RN SDK check-ins) or ci (a pipeline's `beacon deploy`)")
        .choices(["device", "ci"])
        .default("device"),
    )
    .option("--api-url <url>", "Dashboard API base URL (overrides stored config)")
    .action(async (opts: { app: string; name: string; scope: ApiKeyScope; apiUrl?: string }) => {
      const { client } = buildClient({ apiUrl: opts.apiUrl, app: opts.app });
      const resolvedApp = await resolveApp(client, opts.app);
      const { apiKey, key } = await client.post<{ apiKey: ApiKey; key: string }>(`/apps/${resolvedApp.id}/api-keys`, {
        name: opts.name,
        scope: opts.scope,
      });
      console.log(pc.green(`✔ Created "${apiKey.name}" (${apiKey.scope})`));
      printKeyValue({ id: apiKey.id, scope: apiKey.scope, key });
      console.log(pc.dim("  This is the only time the full key is shown — store it somewhere safe now."));
      if (opts.scope === "ci") {
        console.log(
          pc.dim(
            "  For CI/CD: store this as a pipeline secret and set BEACON_API_TOKEN to it — see `beacon deploy --help` for --channel-id, which a CI key needs since it can't list apps/channels.",
          ),
        );
      }
    });

  apiKeys
    .command("revoke")
    .description("Revoke an API key immediately (DELETE /apps/api-keys/:keyId)")
    .requiredOption("--id <id>", "Key id (see `beacon apps api-keys list`)")
    .option("--api-url <url>", "Dashboard API base URL (overrides stored config)")
    .action(async (opts: { id: string; apiUrl?: string }) => {
      const { client } = buildClient({ apiUrl: opts.apiUrl });
      await client.delete(`/apps/api-keys/${opts.id}`);
      console.log(pc.green("✔ Revoked"));
    });

  // -------------------------------------------------------------------------------------------
  // Per-app auto-rollback config + webhook — both previously either a single hardcoded global
  // (crash-rate threshold) or nonexistent (webhook notifications). Null fields mean "use the
  // default"/"none configured", not zero/disabled.
  // -------------------------------------------------------------------------------------------
  const autoRollback = apps.command("auto-rollback").description("Configure per-app crash-aware auto-rollback + webhook");

  autoRollback
    .command("get")
    .description("Show an app's auto-rollback config (GET /apps/:appId)")
    .requiredOption("--app <slug>", "App slug")
    .option("--api-url <url>", "Dashboard API base URL (overrides stored config)")
    .action(async (opts: { app: string; apiUrl?: string }) => {
      const { client } = buildClient({ apiUrl: opts.apiUrl, app: opts.app });
      const { app } = await client.get<{ app: App }>(`/apps/${(await resolveApp(client, opts.app)).id}`);
      printKeyValue({
        minSampleSize: app.autoRollbackMinSampleSize ?? pc.dim("(default: 10)"),
        crashRateThreshold: app.autoRollbackCrashRateThreshold ?? pc.dim("(default: 0.05)"),
        observationWindowMs: app.autoRollbackObservationWindowMs ?? pc.dim("(default: 300000)"),
        webhookUrl: app.webhookUrl ?? pc.dim("(none configured)"),
      });
    });

  autoRollback
    .command("set")
    .description("Update an app's auto-rollback config and/or webhook (PATCH /apps/:appId/auto-rollback-config)")
    .requiredOption("--app <slug>", "App slug")
    .option("--min-sample-size <n>", "Minimum apply_success + crash_detected reports before evaluating")
    .option("--crash-rate-threshold <ratio>", "Crash ratio (0-1) that triggers rollback, e.g. 0.05 for 5%")
    .option("--window-minutes <n>", "Only count events within this many minutes of each other")
    .option("--webhook-url <url>", "POSTed a JSON payload on every rollback (manual or automatic)")
    .option("--clear-webhook", "Remove the currently configured webhook URL")
    .option("--api-url <url>", "Dashboard API base URL (overrides stored config)")
    .action(
      async (opts: {
        app: string;
        minSampleSize?: string;
        crashRateThreshold?: string;
        windowMinutes?: string;
        webhookUrl?: string;
        clearWebhook?: boolean;
        apiUrl?: string;
      }) => {
        const { client } = buildClient({ apiUrl: opts.apiUrl, app: opts.app });
        const resolvedApp = await resolveApp(client, opts.app);

        const body: Record<string, number | string | null> = {};
        if (opts.minSampleSize !== undefined) body.minSampleSize = Number(opts.minSampleSize);
        if (opts.crashRateThreshold !== undefined) body.crashRateThreshold = Number(opts.crashRateThreshold);
        if (opts.windowMinutes !== undefined) body.observationWindowMs = Number(opts.windowMinutes) * 60_000;
        if (opts.webhookUrl !== undefined) body.webhookUrl = opts.webhookUrl;
        if (opts.clearWebhook) body.webhookUrl = null;

        if (Object.keys(body).length === 0) {
          fail("Nothing to update — pass at least one of --min-sample-size, --crash-rate-threshold, --window-minutes, --webhook-url, or --clear-webhook");
        }

        const { app } = await client.patch<{ app: App }>(`/apps/${resolvedApp.id}/auto-rollback-config`, body);
        console.log(pc.green(`✔ Updated auto-rollback config for ${app.slug}`));
        printKeyValue({
          minSampleSize: app.autoRollbackMinSampleSize ?? pc.dim("(default: 10)"),
          crashRateThreshold: app.autoRollbackCrashRateThreshold ?? pc.dim("(default: 0.05)"),
          observationWindowMs: app.autoRollbackObservationWindowMs ?? pc.dim("(default: 300000)"),
          webhookUrl: app.webhookUrl ?? pc.dim("(none configured)"),
        });
      },
    );

  // "Who did what, when" — see packages/server/src/lib/auditLog.ts for exactly which actions get
  // recorded and why it's deliberately not a catch-all activity feed.
  interface AuditLogEntry {
    id: string;
    action: string;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    metadata: Record<string, any>;
    actorName: string | null;
    createdAt: string;
  }

  apps
    .command("audit-log")
    .description("Show who did what, when, for this app (GET /apps/:appId/audit-log)")
    .requiredOption("--app <slug>", "App slug")
    .option("--limit <n>", "Max entries to show", "100")
    .option("--api-url <url>", "Dashboard API base URL (overrides stored config)")
    .action(async (opts: { app: string; limit: string; apiUrl?: string }) => {
      const { client } = buildClient({ apiUrl: opts.apiUrl, app: opts.app });
      const resolvedApp = await resolveApp(client, opts.app);
      const { entries } = await client.get<{ entries: AuditLogEntry[] }>(`/apps/${resolvedApp.id}/audit-log`, {
        limit: opts.limit,
      });

      if (entries.length === 0) {
        console.log(pc.dim("Nothing recorded yet."));
        return;
      }

      printTable(
        ["WHEN", "ACTION", "WHO", "DETAILS"],
        entries.map((e) => [
          new Date(e.createdAt).toLocaleString(),
          e.action,
          e.actorName ?? pc.dim("system"),
          JSON.stringify(e.metadata),
        ]),
      );
    });
}
