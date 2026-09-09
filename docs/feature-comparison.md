# Feature comparison: Beacon vs. Hot Updater vs. Stallion

Beacon starts from Hot Updater's self-hosted, plugin-based model and folds in the
release-management features that make Stallion's hosted product feel more complete, while
staying open-source and self-hostable (nothing calls home).

| Feature | Hot Updater | Stallion | Beacon |
|---|---|---|---|
| Self-hosted | ✅ | ❌ (hosted SaaS) | ✅ |
| Open source | ✅ | ❌ | ✅ |
| Full bundle OTA updates | ✅ | ✅ | ✅ |
| **Binary-diff patch updates** (smaller downloads) | ❌ | ✅ (~98% smaller) | ✅ (`@beacon/core` delta codec — see `packages/core/src/delta.ts`) |
| Gradual rollout by percentage | ➖ (basic) | ✅ | ✅ deterministic device bucketing, monotonic ramp — `packages/core/src/rollout.ts` |
| **Canary/QA device allowlist** (ship to specific devices, hidden from % rollout) | ❌ | ➖ (not shown in the walkthrough video) | ✅ `isReleaseAvailableToDevice` — an allowlisted device sees a release even at 0% rollout — `beacon releases allowlist add/list/remove`, verified live + via integration test |
| Semver / native-version targeting | ✅ | ✅ | ✅ |
| Manual rollback (stop serving a bad release) | ✅ | ✅ | ✅ |
| **🚀 Self-healing rollback** (already-updated devices auto-recover, no manual redeploy) | ➖ (not typical of this class of tool) | ➖ (not shown — the walkthrough video punts "rollback protection" to an unreleased follow-up) | ✅ `autoHealRollback` re-ships the last known-good release's exact bytes the moment anything rolls back — verified live on a real device: broken mandatory release → dashboard "Rollback" click → device auto-recovers on its next check, zero manual redeploy — see `packages/server/src/lib/releaseRecovery.ts` |
| **Crash-aware automatic rollback** | ❌ | ✅ | ✅ server-side crash-rate evaluator — `packages/core/src/autoRollback.ts` — **and** self-heals too, wired into the same `autoHealRollback` path as manual rollback above |
| Per-app crash-rate threshold (not a single global) | ❌ | ➖ (unknown — not detailed in the walkthrough) | ✅ `PATCH /apps/:id/auto-rollback-config` — `beacon apps auto-rollback get/set`, verified via integration test that an override genuinely changes when rollback fires |
| **🚀 Webhook notifications** (Slack/Discord/generic HTTP on rollback) | ❌ | ➖ (unknown — not shown) | ✅ fires on both manual and crash-triggered rollback — verified with a real local HTTP server asserting the exact payload received |
| **🚀 Scheduled rollout ramp** (auto-climb % over time, no manual bumps) | ❌ | ❌ | ✅ linear ramp from any percentage to any target over a set duration — verified live against the real running server over real wall-clock time (10% → 34% → 79% → 100%, exactly on schedule) — `packages/core/src/rolloutRamp.ts` |
| **🚀 Human-readable bundle diff** ("what exactly changed" as real text, not a binary patch) | ❌ | ❌ | ✅ GitHub-style diff — bundles are beautified before diffing, then diffed line-by-line with real line numbers, hunk headers, and word-level highlighting within changed lines, correctly isolating real changes from surrounding unchanged code even in independently-minified ~1 MB builds — verified live: found the exact banner-color and banner-text change, rendered exactly like a `git diff` — `beacon releases diff` / dashboard "Changes" tab |
| **🚀 "Files changed" view** (the same diff, broken down per file like a GitHub PR) | ❌ | ❌ | ✅ partitions the diff by Metro's own module boundaries — the closest thing to a "file" a release bundle retains once Metro strips original paths — listing only the modules that actually differ (542 modules in a real bundle, exactly 1 listed for a real 1-line change) — `beacon releases files` / dashboard "Files" tab |
| **🚀 Real source diff** (actual `App.tsx`/`components/*.tsx`, not the bundle) | ❌ | ❌ | ✅ `beacon deploy` captures a real local `git diff` at deploy time (no hosted git provider API, no token, works with any git host or none) — real file paths, real code, real word-level highlighting, verified live on a real two-commit repo (one modified file, one brand-new file) — `beacon releases source` / dashboard "Source" tab |
| **Bundle signing / integrity** | ➖ (hash only) | ✅ (AES-256, Ed25519) | ✅ Ed25519 signing of every release, verified client-side before apply |
| Real-time analytics dashboard | ➖ (basic console) | ✅ | ✅ adoption curve, crash rate, install success/fail — `/releases/:id/analytics` |
| **QA test-lab** (preview a release before rollout) | ❌ | ✅ | ✅ `qa_test_sessions` + dashboard "Test Lab" tab |
| **🚀 In-app QA version-switcher** (a tester previews an invited release from inside the running app itself, no rollout percentage bump needed) | ❌ | ➖ (a testing/version-switcher modal is part of Stallion's own product tour, but not detailed enough to compare mechanism against) | ✅ inviting a tester (Test Lab tab) automatically allowlists their device; `BeaconUpdater.listQaPreviews/fetchQaPreview/submitQaFeedback` + a ready-made `<BeaconQaSwitcherModal>` let the tester see their invitations, pull the exact release regardless of rolloutPercentage, and report their own pass/fail — verified live end-to-end against the real server (invited vs. uninvited device, fetch vs. refusal, feedback scoped to the caller's own device), no new migrations needed |
| Multiple storage backends | ✅ (plugin system) | ❌ (managed only) | ✅ `packages/providers` — local-fs (dev), S3-compatible (AWS/R2/MinIO/Supabase) |
| **🚀 Multiple database backends** (not fixed to one database) | ✅ (Postgres/D1/Supabase/Firebase) | ❌ (managed only) | ✅ Postgres, MySQL, or SQLite via `BEACON_DB_DRIVER` — three structurally identical schemas (`packages/db/src/schema/`), same features, same 39-test integration suite passing against all three real databases, verified live |
| **🚀 Split System/Bundling databases** (your own release-data DB, decoupled from the platform's own control plane) | ❌ (one DB for everything) | ❌ (managed only) | ✅ a fixed **System DB** (auth/orgs, boot-time only) and an operator-connectable **Bundling DB** (apps/releases/devices) — no shared foreign keys between them, cross-references resolved in application code. Verified live: 6 fresh migrations applied and confirmed zero FKs on `apps`, then the same 39-test suite passing unchanged on Postgres, a real MySQL 8 container, and real SQLite |
| **🚀 Setup wizard + live database activation** (connect a fresh instance's database from the UI/CLI, no restart) | ❌ | ❌ | ✅ a genuinely unconfigured instance shows a setup wizard (dashboard) or accepts `beacon setup connect` (CLI/script/Docker entrypoint); "Activate" on any saved credential tests it, migrates it, and swaps the server's live connection immediately — verified live end-to-end with zero downtime and existing data intact |
| **🚀 Connect + test a database from the UI/CLI, encrypted credential vault** | ❌ | ❌ | ✅ dashboard "Database" settings page **and** `beacon db test/connect/list/remove/activate` CLI commands — pick a driver, test a live connection, save it AES-256-GCM-encrypted at rest, both surfaces hitting the identical API. Backed by a generic, `kind`-discriminated `credentials` table built to be reused by future integrations, not database-only. Verified live end-to-end on both surfaces (test/save/list/delete/activate) with confirmed org-scoped auth and confirmed ciphertext at rest |
| **🚀 Live schema browser + applied-migrations history** | ❌ | ❌ | ✅ reads the real Bundling DB catalog (`information_schema` / `PRAGMA table_info`), not the source code, plus Drizzle's own `__drizzle_migrations` table — dashboard "Database" page's Schema/Migrations tabs **and** `beacon db schema`/`beacon db migrations`, verified live against real databases on all three dialects |
| Team / API key management | ➖ | ✅ | ✅ orgs, roles, revocable API keys, **plus per-app collaborator roles** (`packages/db/src/schema.ts`'s `appMembers`) — additive to org-wide role, verified live via API, CLI, and dashboard |
| React hook for update state | ❌ | ✅ | ✅ `useBeaconUpdate()` + `<BeaconUpdaterProvider>` — reactive state, no hand-rolled `useState`/`useEffect` |
| Auto-check on app foreground | ❌ | ✅ | ✅ built into `<BeaconUpdaterProvider>` (`AppState` foreground transitions), opt-out via a prop |
| Standalone "restart now" API | ❌ | ✅ | ✅ `BeaconUpdater.restartApp()` / `useBeaconUpdate().restartNow()` — decouples staging from applying |
| Release notes + author shown to end users | ➖ | ✅ | ✅ `UpdateInfo.releaseNotes`/`.author`, verified live end-to-end (device API round-trip) |
| Promote a release across channels (no re-upload) | ❌ | ✅ | ✅ `beacon releases promote` / `POST /releases/:id/promote` / dashboard "Promote to channel…" dialog — same signed bytes, verified live (identical hash + signature) |
| CI/CD friendly | ✅ (CLI) | ✅ | ✅ `beacon deploy` CLI, scriptable, no vendor lock-in |
| **🚀 CI-scoped deploy tokens** (a pipeline credential deliberately narrower than a real login) | ❌ (whatever token the CLI has can do everything the CLI can) | ➖ (unknown — not detailed in the walkthrough) | ✅ `scope: "ci"` API keys can create releases (`/channels/*`) and nothing else — can't list apps/channels by slug, can't approve/reject/promote/ramp any release via `/releases/*`, including their own. Every CI-created release is audit-logged with `deployedVia: "ci"` and shown in the dashboard as `CI · <key name>` instead of an author name — both the release table/detail page and Settings → API keys' Scope selector, not CLI-only. Works with any CI platform that runs a Node CLI and sets an env var (GitHub Actions example verified live end-to-end with zero stored login state; `beacon apps api-keys create/list/revoke` or the dashboard) |
| **🚀 Real GitHub integration** (OAuth connect, link a repo, live commit detail on releases) | ❌ | ❌ | ✅ a genuine "Authorize Beacon" OAuth App flow (not a pasted token), searchable repo picker from the account's real repos, and real commit author/message/link fetched live from GitHub for any release with a captured commit. Verified live end-to-end: real OAuth handshake, encrypted-at-rest token confirmed by querying the database directly, and a real release linked to this very repo rendering its actual commit |
| Modern dashboard UI | ➖ | ✅ | ✅ Next.js 15 + Tailwind v4 + shadcn/ui |
| Pricing | Free | Free tier + usage billing | Free, self-hosted (your infra costs only) |

## What's genuinely new here vs. just copying Stallion's feature list

- The diff format (`packages/core/src/delta.ts`) is a from-scratch, dependency-free,
  unit-tested rolling-hash delta codec — not a native `bsdiff` binding — chosen specifically so
  the whole stack (server, CLI, dashboard) stays portable across any Docker base image with no
  native build step.
- Rollout bucketing is deterministic per (device, release) pair (sha256-based), so ramping
  10% → 50% → 100% never un-includes an already-included device — a subtle correctness property
  Stallion's marketing doesn't detail and that naive `Math.random()` rollout implementations get
  wrong.
- Crash-aware rollback runs server-side against a real event stream (`deployment_events`) with
  configurable sample-size and crash-rate thresholds (`AUTO_ROLLBACK_DEFAULTS` in
  `packages/shared/src/types.ts`), not a black box.

**Note on Stallion's "buckets"**: Stallion's product tour presents buckets as "folders which can
contain multiple releases" — that's exactly what a Beacon **channel** already is (`packages/db/src/
schema.ts`'s `channels` table, one row per `(app, name)`), so this isn't a separate concept Beacon
was missing. If anything, Beacon's version is more capable: Stallion's own flow is upload-to-a-
bucket-then-promote-to-production as two distinct steps; Beacon supports deploying directly to any
named channel (`beacon deploy --channel <name>`) **and** promoting an already-signed release from
one channel to another with zero re-upload (`beacon releases promote` / the dashboard's "Promote to
channel…" dialog — see the SDK README's "Promoting a release across channels" section), covering
both workflows rather than only the bucket-then-promote one.

## Honest gaps vs. Stallion (not yet implemented)

- SOC 2 / formal compliance program — that's an organizational certification, not something a
  codebase can claim.
- Native-side brotli decompression and the on-device patch-apply loop are specified precisely
  (see `packages/sdk-react-native/README.md`). Both the **Android** (`./gradlew assembleDebug`,
  local) and **iOS** (`xcodebuild`, via GitHub Actions macOS CI) native modules compile and link
  for real. **Android has since gone all the way**: a real release build downloaded a real signed
  release from a live server, verified it, and applied it — then received a second update as a
  genuine 489-byte binary diff (not a full re-download) and applied that too, confirmed by the
  running app's UI actually changing after each relaunch. That single pass found and fixed six
  real bugs spanning the server's routing, its static file serving, and Android's cleartext-HTTP
  defaults — see the root README's "Verified end-to-end" section. **iOS** has not been run live —
  that needs a real Mac, unavailable in this environment — and its Brotli pod dependency is still
  unwired (Android's is wired and confirmed resolving).
- No hosted/managed offering — Beacon is self-hosted only by design.
