import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { logger } from "hono/logger";
import { getDriver } from "@beacon/db";
import { env } from "./env.js";
import { requireApiKey, requireSession } from "./auth.js";
import { authRoutes } from "./routes/auth.js";
import { appsRoutes } from "./routes/apps.js";
import { releaseRoutes } from "./routes/releases.js";
import { deviceApiRoutes } from "./routes/deviceApi.js";
import { orgsRoutes } from "./routes/orgs.js";
import { qaSessionRoutes } from "./routes/qaSessions.js";
import { systemRoutes } from "./routes/system.js";
import { startRolloutRampScheduler } from "./lib/rolloutRampScheduler.js";
import { startScheduledReleaseScheduler } from "./lib/scheduledReleaseScheduler.js";

const app = new Hono();

app.use("*", logger());
app.use("*", cors());

// `dbDriver` here is deliberately non-sensitive — which of postgres/mysql/sqlite is active, never
// a connection string or credentials — so the dashboard's read-only "Database" settings panel can
// show an operator what's actually configured without a separate authenticated endpoint for it.
app.get("/health", (c) => c.json({ ok: true, service: "beacon-server", dbDriver: getDriver() }));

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
// one route directly (see routes/auth.ts).
api.route("/auth", authRoutes);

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
for (const pattern of ["/apps", "/apps/*", "/channels/*", "/releases/*", "/orgs/*", "/qa-sessions/*", "/system/*", "/credentials/*"]) {
  api.use(pattern, requireSession);
}
for (const pattern of ["/check-for-update", "/report-status"]) {
  api.use(pattern, requireApiKey);
}

api.route("/apps", appsRoutes);
api.route("/", releaseRoutes);
api.route("/orgs", orgsRoutes);
api.route("/", qaSessionRoutes);
api.route("/", systemRoutes);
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
const isMainModule = process.argv[1] != null && fileURLToPath(import.meta.url) === process.argv[1];
if (isMainModule) {
  serve({ fetch: app.fetch, port: env.PORT }, (info) => {
    console.log(`Beacon server listening on http://localhost:${info.port}`);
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
