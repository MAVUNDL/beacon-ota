import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { logger } from "hono/logger";
import { env } from "./env.js";
import { requireApiKey, requireSession } from "./auth.js";
import { authRoutes } from "./routes/auth.js";
import { appsRoutes } from "./routes/apps.js";
import { releaseRoutes } from "./routes/releases.js";
import { deviceApiRoutes } from "./routes/deviceApi.js";
import { orgsRoutes } from "./routes/orgs.js";
import { qaSessionRoutes } from "./routes/qaSessions.js";

const app = new Hono();

app.use("*", logger());
app.use("*", cors());

app.get("/health", (c) => c.json({ ok: true, service: "beacon-server" }));

// Local-fs storage driver serves uploaded bundles/patches straight off disk in dev; point
// BEACON_LOCAL_PUBLIC_BASE_URL at this route (see packages/providers/src/localFs.ts).
app.use("/storage/*", serveStatic({ root: process.env.BEACON_LOCAL_STORAGE_DIR ?? "./.beacon-storage" }));

const api = new Hono();

// Public (no auth): signup/login mint a session; everything else under /auth requires one.
api.route("/auth", authRoutes);

// Dashboard API — JWT bearer session, org-scoped.
const dashboardApi = new Hono();
dashboardApi.use("*", requireSession);
dashboardApi.route("/apps", appsRoutes);
dashboardApi.route("/", releaseRoutes);
dashboardApi.route("/orgs", orgsRoutes);
dashboardApi.route("/", qaSessionRoutes);
api.route("/", dashboardApi);

// Device-facing API — X-Beacon-Key, called by the RN SDK at runtime.
const deviceApi = new Hono();
deviceApi.use("*", requireApiKey);
deviceApi.route("/", deviceApiRoutes);
api.route("/", deviceApi);

app.route("/api/v1", api);

app.notFound((c) => c.json({ error: "Not found" }, 404));
app.onError((err, c) => {
  console.error(err);
  return c.json({ error: "Internal server error" }, 500);
});

serve({ fetch: app.fetch, port: env.PORT }, (info) => {
  console.log(`Beacon server listening on http://localhost:${info.port}`);
});

export { app };
