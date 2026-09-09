import type {
  ApiKey,
  ApiKeyScope,
  App,
  Channel,
  DeploymentEventType,
  Organization,
  Platform,
  QaSessionStatus,
  QaTestSession,
  Release,
  ReleaseStatus,
  User,
  UserRole,
} from "@beacon/shared";

/**
 * Typed fetch client for the Beacon dashboard API (packages/server, base path /api/v1).
 * Reads the bearer token from localStorage (see lib/auth-context.tsx for the tradeoffs of
 * that storage choice) and throws a typed ApiError with the server's JSON error message on
 * any non-2xx response.
 */

export const API_BASE_URL =
  process.env.NEXT_PUBLIC_BEACON_API_URL?.replace(/\/$/, "") ?? "http://localhost:4000/api/v1";

export const AUTH_TOKEN_STORAGE_KEY = "beacon.token";

/** One GitHub-style diff hunk — shared shape between the whole-bundle diff and the per-file
 *  ("Files changed") diff, since both are the same rendering fed a different slice of hunks. */
export interface DiffHunkDto {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: {
    type: "add" | "remove" | "context";
    oldLineNumber: number | null;
    newLineNumber: number | null;
    segments: { text: string; changed: boolean }[];
  }[];
}

export class ApiError extends Error {
  status: number;
  details?: unknown;

  constructor(message: string, status: number, details?: unknown) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.details = details;
  }
}

function getToken(): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage.getItem(AUTH_TOKEN_STORAGE_KEY);
  } catch {
    return null;
  }
}

function extractErrorMessage(body: unknown, fallback: string): string {
  if (body && typeof body === "object" && "error" in body) {
    const err = (body as { error: unknown }).error;
    if (typeof err === "string") return err;
    if (err && typeof err === "object") {
      // zod .flatten() shape: { formErrors: string[], fieldErrors: {...} }
      const flat = err as { formErrors?: string[]; fieldErrors?: Record<string, string[]> };
      const fieldMsg = flat.fieldErrors ? Object.values(flat.fieldErrors).flat()[0] : undefined;
      return flat.formErrors?.[0] ?? fieldMsg ?? fallback;
    }
  }
  return fallback;
}

type RequestOptions = {
  method?: "GET" | "POST" | "PATCH" | "DELETE" | "PUT";
  json?: unknown;
  formData?: FormData;
  signal?: AbortSignal;
};

async function request<T>(path: string, opts: RequestOptions = {}): Promise<T> {
  const token = getToken();
  const headers: Record<string, string> = {};
  if (token) headers.Authorization = `Bearer ${token}`;

  let body: BodyInit | undefined;
  if (opts.formData) {
    body = opts.formData;
  } else if (opts.json !== undefined) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(opts.json);
  }

  let res: Response;
  try {
    res = await fetch(`${API_BASE_URL}${path}`, {
      method: opts.method ?? "GET",
      headers,
      body,
      signal: opts.signal,
    });
  } catch {
    throw new ApiError(
      `Could not reach the Beacon API at ${API_BASE_URL}. Is the server running?`,
      0,
    );
  }

  const text = await res.text();
  const data = text ? safeJsonParse(text) : undefined;

  if (!res.ok) {
    throw new ApiError(extractErrorMessage(data, `Request failed with status ${res.status}`), res.status, data);
  }
  return data as T;
}

function safeJsonParse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return { error: text };
  }
}

// ---------------------------------------------------------------------------
// Auth
// ---------------------------------------------------------------------------

export type AuthUser = Pick<User, "id" | "name" | "email" | "role"> & { orgId?: string };

/** A per-app collaborator row — additive to the user's org-wide role (see
 *  packages/db/src/schema.ts's `appMembers` comment). Not part of `@beacon/shared`'s Zod schemas
 *  since it's purely a dashboard-facing join shape, the same way `authorName` on `Release` is. */
export type AppMember = {
  id: string;
  appId: string;
  userId: string;
  role: UserRole;
  createdAt: string;
  name: string;
  email: string;
};

/** `Release` minus `createdByUserId`, plus the `authorName`/`authorIsSelf` the server joins in on
 *  read in its place (see `packages/server/src/routes/releases.ts`'s `attachAuthorName(s)`) —
 *  `createdByUserId` itself is never sent to the client, so it's typed out here rather than left
 *  as a field that's always `undefined` at runtime. */
export type ReleaseWithAuthor = Omit<Release, "createdByUserId"> & { authorName: string | null; authorIsSelf: boolean };

export const api = {
  // `/health` is mounted directly on the server's top-level app, not under `/api/v1` like every
  // other route here — it's meant to work as a plain unauthenticated liveness probe. `dbDriver`
  // is deliberately the only non-trivial field: which of postgres/mysql/sqlite is active, never a
  // connection string or credentials, so the "Database" settings page can show what's actually
  // configured without needing its own authenticated endpoint.
  system: {
    health: async () => {
      const origin = API_BASE_URL.replace(/\/api\/v1\/?$/, "");
      const res = await fetch(`${origin}/health`);
      if (!res.ok) throw new ApiError(`Health check failed (${res.status})`, res.status);
      return res.json() as Promise<{
        ok: boolean;
        service: string;
        dbDriver: "postgres" | "mysql" | "sqlite";
        bundlingDriver: "postgres" | "mysql" | "sqlite";
        bundlingConfigured: boolean;
      }>;
    },
    // Live introspection of the actual running **Bundling** DB — not generated from source, read
    // back from the database's own catalog. See packages/server/src/lib/systemIntrospection.ts.
    schema: () =>
      request<{ tables: { name: string; columns: { name: string; type: string; nullable: boolean }[] }[] }>("/system/schema"),
    migrations: () => request<{ migrations: { hash: string; createdAt: string | null }[] }>("/system/migrations"),
  },

  // Unauthenticated on purpose — a brand new install has no org/user rows yet, so there's no
  // session to check. See packages/server/src/routes/setup.ts's doc comment.
  setup: {
    status: () => request<{ configured: boolean }>("/setup/status"),
    connect: (body: { driver: "postgres" | "mysql" | "sqlite"; connectionString: string }) =>
      request<{ configured: true }>("/setup/connect", { method: "POST", json: body }),
  },

  // A generic, encrypted-at-rest credential vault (see packages/db/src/schema/system/postgres.ts's
  // `credentials` table doc comment) — today only `database` kind is implemented, but the shape
  // is deliberately reusable for whatever the next integration needs to store a secret for. Every
  // saved connection here is a candidate **Bundling DB** — the database this server's own System
  // DB (auth, orgs) lives in is a fixed, boot-time deployment detail, never something a saved
  // credential can switch. "Save" alone doesn't make the server use it; "Activate" does — see
  // packages/db/src/bundlingClient.ts's doc comment for why that's safe to do without a restart.
  credentials: {
    database: {
      list: () =>
        request<{
          credentials: { id: string; name: string; driver: string; createdByName: string | null; createdAt: string }[];
        }>("/credentials/database"),
      test: (body: { driver: "postgres" | "mysql" | "sqlite"; connectionString: string }) =>
        request<{ ok: true; message: string } | { ok: false; reason: string }>("/credentials/database/test", {
          method: "POST",
          json: body,
        }),
      create: (body: { name: string; driver: "postgres" | "mysql" | "sqlite"; connectionString: string }) =>
        request<{ credential: { id: string; name: string; driver: string; createdAt: string } }>("/credentials/database", {
          method: "POST",
          json: body,
        }),
      remove: (credentialId: string) =>
        request<{ deleted: true }>(`/credentials/database/${credentialId}`, { method: "DELETE" }),
      activate: (credentialId: string) =>
        request<{ activated: true }>(`/credentials/database/${credentialId}/activate`, { method: "POST" }),
    },
  },

  // OAuth-based integrations — GitHub today, the same generic credential vault ready for whatever
  // comes next. Only one connected account per org (reconnecting replaces it), unlike the database
  // vault's several-candidates-at-once shape — see packages/server/src/routes/integrations.ts.
  integrations: {
    github: {
      status: () => request<{ configured: boolean; connected: boolean; login: string | null }>("/integrations/github/status"),
      // Returns the URL to send the browser to — the caller does `window.location.href = url`,
      // it isn't something `request()` can just follow itself (this leaves the app entirely).
      authorize: () => request<{ url: string }>("/integrations/github/authorize"),
      // Called from the callback page after GitHub redirects back with `?code=&state=`.
      callback: (body: { code: string; state: string }) =>
        request<{ connected: true; login: string }>("/integrations/github/callback", { method: "POST", json: body }),
      disconnect: () => request<{ disconnected: true }>("/integrations/github", { method: "DELETE" }),
      repos: () => request<{ repos: { owner: string; name: string; fullName: string; private: boolean }[] }>("/integrations/github/repos"),
    },
  },

  auth: {
    signup: (body: { orgName: string; name: string; email: string; password: string }) =>
      request<{ token: string; user: AuthUser; org: Organization }>("/auth/signup", {
        method: "POST",
        json: body,
      }),
    login: (body: { email: string; password: string }) =>
      request<{ token: string; user: AuthUser }>("/auth/login", { method: "POST", json: body }),
    me: () => request<AuthUser & { orgId: string }>("/auth/me"),
  },

  apps: {
    list: () => request<{ apps: App[] }>("/apps"),
    create: (body: { name: string; slug: string; platform: Platform; bundleId: string }) =>
      request<{ app: App }>("/apps", { method: "POST", json: body }),
    get: (appId: string) => request<{ app: App }>(`/apps/${appId}`),
    remove: (appId: string) => request<{ deleted: true }>(`/apps/${appId}`, { method: "DELETE" }),
    // Per-app crash-aware auto-rollback overrides + webhook. Null fields mean "use the default"/
    // "no webhook configured". No dashboard UI wired to this yet (CLI: `beacon apps auto-rollback
    // get/set`) — ready for when there is.
    updateAutoRollbackConfig: (
      appId: string,
      body: {
        minSampleSize?: number | null;
        crashRateThreshold?: number | null;
        observationWindowMs?: number | null;
        webhookUrl?: string | null;
      },
    ) => request<{ app: App }>(`/apps/${appId}/auto-rollback-config`, { method: "PATCH", json: body }),

    // Links (or unlinks, passing both null) this app to a GitHub repo — see Settings >
    // Integrations > GitHub. The server tests the org's stored GitHub connection can actually
    // reach it before saving, so a stale/revoked connection surfaces immediately rather than
    // silently linking a repo nothing can ever fetch commits from.
    linkGithub: (appId: string, body: { owner: string | null; repo: string | null }) =>
      request<{ app: App }>(`/apps/${appId}/github`, { method: "PATCH", json: body }),

    channels: {
      list: (appId: string) => request<{ channels: Channel[] }>(`/apps/${appId}/channels`),
      create: (appId: string, body: { name: string }) =>
        request<{ channel: Channel }>(`/apps/${appId}/channels`, { method: "POST", json: body }),
      // Gates every future release created (or promoted into) this channel behind a teammate's
      // approval — see ReleaseStatusEnum's "pending_approval" comment. Doesn't touch releases
      // that already exist.
      updateApproval: (appId: string, channelId: string, requireApproval: boolean) =>
        request<{ channel: Channel }>(`/apps/${appId}/channels/${channelId}`, {
          method: "PATCH",
          json: { requireApproval },
        }),
    },

    // Every release across every channel of this app, newest first — for the "compare to any
    // release" picker (a channel's own release list doesn't let you compare e.g. a staging
    // release against what's live in production). `channelName` disambiguates labels, which are
    // only unique per-channel.
    allReleases: (appId: string, limit = 100) =>
      request<{ releases: (ReleaseWithAuthor & { channelName: string | null })[] }>(
        `/apps/${appId}/releases?limit=${limit}`,
      ),

    // "Who did what, when" — see packages/server/src/lib/auditLog.ts for exactly which actions
    // get recorded. `actorName` is null for a system-initiated action (a crash-triggered
    // auto-rollback, a scheduled release activating itself), not a missing value.
    auditLog: (appId: string, limit = 100) =>
      request<{
        entries: {
          id: string;
          action: string;
          targetType: string;
          targetId: string | null;
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          metadata: Record<string, any>;
          actorName: string | null;
          createdAt: string;
        }[];
      }>(`/apps/${appId}/audit-log?limit=${limit}`),

    devices: {
      list: (appId: string, limit = 100) =>
        request<{ devices: import("@beacon/shared").Device[] }>(`/apps/${appId}/devices?limit=${limit}`),
    },

    apiKeys: {
      list: (appId: string) => request<{ apiKeys: ApiKey[] }>(`/apps/${appId}/api-keys`),
      create: (appId: string, body: { name: string; scope?: ApiKeyScope }) =>
        request<{ apiKey: ApiKey; key: string }>(`/apps/${appId}/api-keys`, {
          method: "POST",
          json: body,
        }),
      // NOTE: matches the server's actual mount point (appsRoutes registers this path itself,
      // and the router is mounted at /apps) — not the app-scoped shape you might expect.
      revoke: (keyId: string) =>
        request<{ revoked: true }>(`/apps/api-keys/${keyId}`, { method: "DELETE" }),
    },

    // Per-app collaborator roles — additive to a user's org-wide role. See the `appMembers`
    // comment in packages/db/src/schema.ts for why this is separate from `orgs.addMember` below
    // (which creates a brand-new account org-wide; this only grants an *existing* org member
    // access to one specific app).
    members: {
      list: (appId: string) => request<{ members: AppMember[] }>(`/apps/${appId}/members`),
      add: (appId: string, body: { userId: string; role: UserRole }) =>
        request<{ member: AppMember }>(`/apps/${appId}/members`, { method: "POST", json: body }),
      remove: (appId: string, userId: string) =>
        request<{ removed: true }>(`/apps/${appId}/members/${userId}`, { method: "DELETE" }),
    },
  },

  channels: {
    releases: {
      list: (channelId: string, limit = 100) =>
        request<{ releases: ReleaseWithAuthor[] }>(`/channels/${channelId}/releases?limit=${limit}`),
      create: (channelId: string, formData: FormData) =>
        request<{ release: Release }>(`/channels/${channelId}/releases`, {
          method: "POST",
          formData,
        }),
    },
  },

  releases: {
    get: (releaseId: string) => request<{ release: ReleaseWithAuthor }>(`/releases/${releaseId}`),
    update: (
      releaseId: string,
      body: { rolloutPercentage?: number; status?: ReleaseStatus; description?: string },
    ) => request<{ release: Release }>(`/releases/${releaseId}`, { method: "PATCH", json: body }),
    // `recoveryRelease` is non-null when a last-known-good release existed and its bundle was
    // still in storage — see packages/server/src/lib/releaseRecovery.ts's `autoHealRollback` doc
    // comment. Devices already on the rolled-back release pick it up on their next check.
    rollback: (releaseId: string) =>
      request<{ release: Release; recoveryRelease: Release | null }>(`/releases/${releaseId}/rollback`, {
        method: "POST",
      }),
    // Approval gate (channels.requireApproval) — moves a "pending_approval" release to "active".
    // The server rejects self-approval (403) regardless of what the UI allows through.
    approve: (releaseId: string) =>
      request<{ release: Release }>(`/releases/${releaseId}/approve`, { method: "POST" }),
    reject: (releaseId: string) =>
      request<{ release: Release }>(`/releases/${releaseId}/reject`, { method: "POST" }),
    // Copies an already-uploaded, already-signed release into a different channel of the same
    // app — no re-upload. See packages/server/src/routes/releases.ts's `promote` handler doc.
    promote: (releaseId: string, body: { targetChannelId: string; rolloutPercentage?: number }) =>
      request<{ release: Release }>(`/releases/${releaseId}/promote`, { method: "POST", json: body }),
    // Scheduled rollout ramp — climbs rolloutPercentage to a target over a duration automatically
    // (see @beacon/core's rolloutRamp.ts). No dashboard UI wired to these yet (CLI: `beacon
    // releases ramp start/cancel`) — ready for when there is.
    startRamp: (releaseId: string, body: { targetPercentage: number; durationMs: number }) =>
      request<{ release: Release }>(`/releases/${releaseId}/ramp`, { method: "POST", json: body }),
    cancelRamp: (releaseId: string) =>
      request<{ release: Release }>(`/releases/${releaseId}/ramp`, { method: "DELETE" }),
    // Canary/QA device targeting — an allowlisted device sees the release even at 0% rollout,
    // hidden from everyone else. See @beacon/core's `isReleaseAvailableToDevice` and
    // packages/server/src/lib/rolloutRules.ts. No dashboard UI wired to these yet (CLI: `beacon
    // releases allowlist add/list/remove`) — these three methods are ready for when there is.
    allowlist: {
      list: (releaseId: string) => request<{ deviceIds: string[] }>(`/releases/${releaseId}/allowlist`),
      add: (releaseId: string, deviceIds: string[]) =>
        request<{ deviceIds: string[] }>(`/releases/${releaseId}/allowlist`, { method: "POST", json: { deviceIds } }),
      remove: (releaseId: string, deviceId: string) =>
        request<{ deviceIds: string[] }>(`/releases/${releaseId}/allowlist/${encodeURIComponent(deviceId)}`, {
          method: "DELETE",
        }),
    },
    // Human-readable text diff between a release and the one it's compared against — genuinely
    // different from the compressed binary patch a device downloads (that answers "how many
    // bytes"; this answers "what code"). GitHub-style: beautified source, line-based hunks with
    // real line numbers, word-level highlight within changed lines — both for the whole bundle
    // and, in `files`, broken down per Metro module ("Files changed"). `compareToReleaseId`
    // overrides the server's own auto-picked comparison (the immediately preceding release) with
    // any other release of the same app, any channel — e.g. comparing a staging release against
    // what's currently live in production. See packages/server/src/lib/bundleDiff.ts.
    diff: (releaseId: string, compareToReleaseId?: string) =>
      request<{
        releaseId: string;
        comparedToReleaseId: string | null;
        comparedToLabel: number | null;
        available: boolean;
        reason?: string;
        beautified?: boolean;
        stats?: { linesAdded: number; linesRemoved: number };
        hunks?: DiffHunkDto[];
        files?: {
          moduleId: number;
          status: "added" | "removed" | "modified";
          beautified: boolean;
          stats: { linesAdded: number; linesRemoved: number };
          hunks: DiffHunkDto[];
        }[] | null;
        filesNote?: string;
      }>(`/releases/${releaseId}/diff${compareToReleaseId ? `?compareTo=${compareToReleaseId}` : ""}`),
    // Real React Native source — actual file paths, actual human-authored code — captured
    // client-side by `beacon deploy` as a real `git diff` at deploy time (never derived from the
    // bundle, which never contains it). Only available for releases deployed from a git checkout
    // whose previous commit was still available locally. See packages/server/src/lib/sourceDiff.ts.
    sourceDiff: (releaseId: string) =>
      request<{
        releaseId: string;
        comparedToLabel: number | null;
        available: boolean;
        reason?: string;
        commitSha?: string;
        files?: {
          oldPath: string | null;
          newPath: string | null;
          status: "added" | "removed" | "modified" | "renamed";
          binary: boolean;
          stats: { linesAdded: number; linesRemoved: number };
          hunks: DiffHunkDto[];
        }[];
      }>(`/releases/${releaseId}/source-diff`),
    // The whole project at this release's commit, browsable — GitHub's "Code" tab, not its diff
    // view. Same capture mechanism as sourceDiff (a real local git read at deploy time). `files`
    // omits content (the tree can be sizeable) — fetch one file's content with `projectFileContent`.
    projectFiles: (releaseId: string) =>
      request<{
        available: boolean;
        reason?: string;
        commitSha?: string;
        files?: { path: string; size: number; binary: boolean }[];
      }>(`/releases/${releaseId}/project-files`),
    projectFileContent: (releaseId: string, path: string) =>
      request<{ path: string; size: number; content: string }>(
        `/releases/${releaseId}/project-files/content?path=${encodeURIComponent(path)}`,
      ),
    analytics: (releaseId: string) =>
      request<{
        releaseId: string;
        eventCounts: { eventType: DeploymentEventType; count: number }[];
        adoptionByDay: { day: string; count: number }[];
        summary: {
          installSuccessCount: number;
          installFailCount: number;
          crashCount: number;
          crashRate: number;
        };
      }>(`/releases/${releaseId}/analytics`),

    qaSessions: {
      list: (releaseId: string) =>
        request<{ qaSessions: QaTestSession[] }>(`/releases/${releaseId}/qa-sessions`),
      create: (releaseId: string, body: { testerDeviceId: string }) =>
        request<{ qaSession: QaTestSession }>(`/releases/${releaseId}/qa-sessions`, {
          method: "POST",
          json: body,
        }),
    },

    // Real commit detail fetched live from GitHub for this release's `commitSha` — who authored
    // it (their actual GitHub identity, not just local git config), and a real link to the commit.
    // Needs both the org connected to GitHub and this release's app linked to a repo; either
    // missing (or GitHub itself erroring) comes back as `available: false` with a plain-English
    // `reason`, never a thrown error the caller has to guess at. See
    // packages/server/src/routes/integrations.ts.
    commit: (releaseId: string) =>
      request<
        | {
            available: true;
            repoFullName: string;
            commit: {
              sha: string;
              message: string;
              htmlUrl: string;
              authorName: string;
              authorAvatarUrl: string | null;
              authorLogin: string | null;
              committedAt: string;
            };
          }
        | { available: false; reason: string }
      >(`/releases/${releaseId}/commit`),
  },

  qaSessions: {
    update: (sessionId: string, body: { status: QaSessionStatus; feedback?: string }) =>
      request<{ qaSession: QaTestSession }>(`/qa-sessions/${sessionId}`, {
        method: "PATCH",
        json: body,
      }),
  },

  orgs: {
    me: () => request<{ org: Organization; members: (Pick<User, "id" | "name" | "email" | "role"> & { createdAt: string })[] }>(
      "/orgs/me",
    ),
    addMember: (body: { name: string; email: string; password: string; role: Exclude<UserRole, "owner"> }) =>
      request<{ member: Pick<User, "id" | "name" | "email" | "role"> }>("/orgs/me/members", {
        method: "POST",
        json: body,
      }),
  },
};
