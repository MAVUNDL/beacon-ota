import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { logger } from "hono/logger";
import { getSystemDriver, getBundlingDriver, isBundlingConfigured, markBundlingBootProbeResult, probeBundlingSchemaReady } from "@beacon/db";
import { env } from "./env.js";
import { requireApiKey, requireSession, requireSessionOrCiKey } from "./auth.js";
import { authRoutes } from "./routes/auth.js";
import { appsRoutes } from "./routes/apps.js";
import { releaseRoutes } from "./routes/releases.js";
import { deviceApiRoutes } from "./routes/deviceApi.js";
import { orgsRoutes } from "./routes/orgs.js";
import { qaSessionRoutes } from "./routes/qaSessions.js";
import { qaPreviewRoutes } from "./routes/qaPreview.js";
import { systemRoutes } from "./routes/system.js";
import { setupRoutes } from "./routes/setup.js";
import { integrationsRoutes } from "./routes/integrations.js";
import { startRolloutRampScheduler } from "./lib/rolloutRampScheduler.js";
import { startScheduledReleaseScheduler } from "./lib/scheduledReleaseScheduler.js";

const app = new Hono();

app.use("*", logger());
app.use("*", cors());

// `dbDriver`/`bundlingConfigured` here are deliberately non-sensitive — which dialects are active
// and whether the Bundling DB has been connected yet, never a connection string or credentials —
// so the dashboard's setup wizard and "Database" settings panel can show an operator what's
// actually configured without a separate authenticated endpoint for it.
app.get("/health", (c) =>
  c.json({ ok: true, service: "beacon-server", dbDriver: getSystemDriver(), bundlingDriver: getBundlingDriver(), bundlingConfigured: isBundlingConfigured() }),
);

// Local-fs storage driver serves uploaded bundles/patches straight off disk in dev; point
// BEACON_LOCAL_PUBLIC_BASE_URL at this route (see packages/providers/src/localFs.ts).
//
// FIX: without `rewriteRequestPath`, serveStatic serves `root + request.path` verbatim — for a
// request to "/storage/<key>" that means looking up "<root>/storage/<key>", but uploaded files
// live at "<root>/<key>" (no nested "storage" folder; LocalFsProvider.upload() writes there
// directly). Every download 404'd until this was caught by an actual device trying to fetch a
// real uploaded bundle — uploads themselves never exercised this path, so nothing before this
// point had ever actually served a file back out.
app.use(
  "/storage/*",
  serveStatic({
    root: process.env.BEACON_LOCAL_STORAGE_DIR ?? "./.beacon-storage",
    rewriteRequestPath: (path) => path.replace(/^\/storage/, ""),
  }),
);

const api = new Hono();

// Public (no auth): signup/login mint a session; GET /auth/me requires one, applied to just that
// one route directly (see routes/auth.ts). Setup is public too — a brand new install has no
// org/user rows yet to check a session against (see routes/setup.ts's doc comment).
api.route("/auth", authRoutes);
api.route("/", setupRoutes);

// Auth is applied here, against explicit CONCRETE path patterns on the top-level `api` app —
// deliberately not via a `"*"` middleware on a wrapper app (or even directly on a leaf router)
// mounted at prefix "/". Two earlier attempts at this both leaked: a `"*"` registered anywhere
// (a wrapper app, or a leaf router itself) that ends up mounted at "/" is NOT scoped by Hono to
// just that app/router's own routes — a "/" mount prefix adds no distinguishing path segment, so
// the wildcard matches literally everything else mounted on the same parent too. Concretely,
// requireSession (registered first) was matching and short-circuiting every request under "/",
// including the device API's — confirmed via a real device failing to check for updates with
// requireSession's "Missing bearer token" instead of ever reaching deviceApiRoutes. Explicit
// patterns below have no such ambiguity: each only matches the real paths it names.
for (const pattern of ["/apps", "/apps/*", "/releases/*", "/orgs/*", "/qa-sessions/*", "/system/*", "/credentials/*", "/integrations/*"]) {
  api.use(pattern, requireSession);
}
for (const pattern of ["/check-for-update", "/report-status", "/qa-preview/*"]) {
  api.use(pattern, requireApiKey);
}
// "/channels/*" is the one path a CI/CD pipeline needs — `POST /channels/:id/releases` (deploy)
// and `GET /channels/:id/releases` (the CLI's own recent-releases lookup for its source-diff
// heuristic) — so it gets the dual-auth middleware instead of a bare dashboard-only session check.
// A real human dashboard session still works here exactly as before; a `scope: "ci"` API key is
// the addition. See auth.ts's `requireSessionOrCiKey` doc comment for why this is deliberately
// narrower than the rest of the session-gated surface.
api.use("/channels/*", requireSessionOrCiKey);

// Everything that reads/writes actual release data needs a working, migrated Bundling DB — a
// brand new install has neither yet (see `@beacon/db`'s `bundlingClient.ts`). Gated here, once,
// rather than in each route file, and deliberately NOT covering `/orgs/*`/`/system/*`/
// `/credentials/*` — an operator has to be able to log in, and to test/save/activate a Bundling DB
// connection, before one is configured at all; that's the entire point of the setup flow.
const BUNDLING_DEPENDENT_PATTERNS = [
  "/apps",
  "/apps/*",
  "/channels/*",
  "/releases/*",
  "/qa-sessions/*",
  "/qa-preview/*",
  "/check-for-update",
  "/report-status",
];
for (const pattern of BUNDLING_DEPENDENT_PATTERNS) {
  api.use(pattern, async (c, next) => {
    if (!isBundlingConfigured()) {
      return c.json(
        { error: "not_configured", message: "No database is connected yet for release data — complete setup first." },
        503,
      );
    }
    await next();
  });
}

api.route("/apps", appsRoutes);
api.route("/", releaseRoutes);
api.route("/orgs", orgsRoutes);
api.route("/", qaSessionRoutes);
api.route("/", qaPreviewRoutes);
api.route("/", systemRoutes);
api.route("/", integrationsRoutes);
api.route("/", deviceApiRoutes);

app.route("/api/v1", api);

app.notFound((c) => c.json({ error: "Not found" }, 404));
app.onError((err, c) => {
  console.error(err);
  return c.json({ error: "Internal server error" }, 500);
});

// Guards the real `serve()` call to only run when this file is executed directly (`tsx
// src/index.ts` / `tsx watch src/index.ts`), not when it's *imported* — e.g. by
// `routes/releases.test.ts`, which imports `app` to drive real requests through it in-process via
// Hono's own `app.request()`, without also binding to `env.PORT` and colliding with a real running
// dev server (or, in CI, just binding a port nothing asked it to). Deliberately not a `NODE_ENV
// === "test"` check — that relies on a convention this file has no reason to assume every runner
// sets; comparing `import.meta.url` against `process.argv[1]` (the standard "am I the entrypoint"
// idiom) is true only when Node/tsx actually launched this file, regardless of how it got there.
// Real, honest check — not inferred from an env var being set (DATABASE_URL always has a
// default) — of whether the Bundling DB is actually reachable and migrated. Run unconditionally at
// module load, not just when this file is the real entrypoint: `releases.test.ts` imports `app`
// directly (via Hono's own `app.request()`, no real server bound) and needs the exact same probe
// result every real request path gets, or every bundling-dependent route would 503 forever in
// tests regardless of the real database's state.
markBundlingBootProbeResult(await probeBundlingSchemaReady());

const isMainModule = process.argv[1] != null && fileURLToPath(import.meta.url) === process.argv[1];
if (isMainModule) {
  serve({ fetch: app.fetch, port: env.PORT }, (info) => {
    console.log(`Beacon server listening on http://localhost:${info.port}`);
    console.log(`  System DB driver:   ${getSystemDriver()}`);
    console.log(`  Bundling DB driver: ${getBundlingDriver()} (configured: ${isBundlingConfigured()})`);
    // Logged explicitly because a real session lost real time to this exact misconfiguration: if
    // this process was started with a bare `tsx watch src/index.ts` instead of the `dev`/`start`
    // script's `--env-file-if-exists=.env`, `.env` is silently never loaded and every generated
    // download URL falls back to `localhost` — which an Android emulator (or any device on a
    // different host) can never reach. Printing the effective value at boot makes a wrong one
    // obvious immediately, instead of only surfacing as a device-side download failure later.
    console.log(
      `  BEACON_LOCAL_PUBLIC_BASE_URL = ${process.env.BEACON_LOCAL_PUBLIC_BASE_URL ?? "(unset — defaults to this server's own localhost URL)"}`,
    );
  });
  // Only in the real server process — see rolloutRampScheduler.ts's doc comment for why an
  // imported `app` (releases.test.ts) must never also start a real background interval.
  startRolloutRampScheduler();
  startScheduledReleaseScheduler();
}

export { app };
