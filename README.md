# Beacon

Self-hosted, open-source over-the-air (OTA) update platform for React Native. Beacon starts
from [Hot Updater](https://hot-updater.dev)'s self-hosted, plugin-based model and adds the
release-management depth of [Stallion](https://stalliontech.io) — binary-diff patch updates,
gradual rollout, crash-aware auto-rollback, bundle signing, real-time analytics, and a QA test
lab — behind a modern dashboard. See [`docs/feature-comparison.md`](./docs/feature-comparison.md)
for the full breakdown and [`SPEC.md`](./SPEC.md) for the architecture/contract every package is
built against.

## What's here

| Package | What it is |
|---|---|
| [`packages/shared`](./packages/shared) | Zod schemas + TS types every other package imports — the single source of truth for entity shapes and API payloads |
| [`packages/core`](./packages/core) | Pure logic: the delta diff/patch codec, deterministic rollout bucketing, Ed25519 signing, AES-256-GCM, crash-aware auto-rollback evaluator — **17 unit tests** |
| [`packages/db`](./packages/db) | drizzle-orm Postgres schema (10 tables), migrations, seed script |
| [`packages/providers`](./packages/providers) | Storage plugin interface — local-fs (dev) and S3-compatible (AWS S3 / Cloudflare R2 / MinIO) backends |
| [`packages/server`](./packages/server) | Hono API — dashboard API (JWT) + device-facing API (API key), rollout gating, auto-rollback — **6 unit tests** |
| [`packages/cli`](./packages/cli) | The `beacon` CLI — login, apps, channels, api-keys, deploy, rollout, rollback, releases, keygen |
| [`packages/sdk-react-native`](./packages/sdk-react-native) | The RN client SDK — JS layer verified, native iOS/Android modules specified (unbuilt, see its README) |
| [`apps/dashboard`](./apps/dashboard) | Next.js 15 + Tailwind v4 + shadcn/ui dashboard |
| [`examples/react-native-app`](./examples/react-native-app) | Minimal example app wired to the SDK |

Every package that can be typechecked/tested without a live device or database has been —
`pnpm exec turbo run typecheck` and `pnpm exec turbo run test` both pass clean across all 9
buildable packages as of this writing.

## Quickstart

```bash
# 1. Install pnpm if you don't have it
corepack enable   # or: npm install -g pnpm

# 2. Install dependencies
pnpm install

# 3. Start Postgres + MinIO for local dev
pnpm docker:up

# 4. Configure the server
cp .env.example .env
# For local-fs storage (default) you don't need to touch anything else.
# For S3/R2, uncomment and fill in the BEACON_S3_* vars.

# 5. Run migrations and seed a demo org/app
pnpm db:migrate
pnpm db:seed
# -> prints demo@beacon.dev / beacon-demo, and a demo-app slug

# 6. Start the API server
pnpm --filter @beacon/server dev
# -> http://localhost:4000

# 7. Start the dashboard (separate terminal)
cd apps/dashboard && cp .env.local.example .env.local && pnpm dev
# -> http://localhost:3000 — sign up, or log in with the seeded demo user

# 8. Use the CLI
pnpm --filter @beacon/cli exec tsx src/index.ts login
pnpm --filter @beacon/cli exec tsx src/index.ts deploy --app demo-app --channel production --bundle ./my-bundle.js
```

## How a release actually moves

1. `beacon deploy` (or the dashboard's "New Release" dialog) uploads a bundle. The server hashes
   it, diffs it against the channel's previous release with the delta codec in
   [`packages/core/src/delta.ts`](./packages/core/src/delta.ts), signs it with the app's Ed25519
   key, and stores both the full bundle and (if it's meaningfully smaller) the diff.
2. The RN SDK's `checkForUpdate()` calls `POST /check-for-update`. The server walks releases
   newest-first, skips anything the device doesn't qualify for by semver range or rollout
   percentage (deterministic per-device bucketing — see
   [`packages/core/src/rollout.ts`](./packages/core/src/rollout.ts)), and returns either a diff
   or full-bundle download depending on what that specific device already has installed.
3. The SDK downloads, verifies the Ed25519 signature client-side, and only then swaps the bundle
   in — reporting `apply_success`/`apply_fail` back to the server either way.
4. If a device reports `crash_detected` shortly after applying a release, the server re-evaluates
   that release's crash rate (see
   [`packages/core/src/autoRollback.ts`](./packages/core/src/autoRollback.ts)) and can pull it
   back automatically before the rest of the rollout ever sees it.

## Verified end-to-end

Beyond typechecks and unit tests, the full product loop has been run for real, once, against a
live stack: Docker Postgres + MinIO, the actual server, the actual dashboard (real login as a
seeded user), an app and two releases created via the actual `beacon` CLI, and a real Android
**release** build (not debug) of `examples/react-native-app`-equivalent running on an emulator.

- A release build showing "VERSION 1" checked for updates against the live server, downloaded a
  real Ed25519-signed ~1&nbsp;MB bundle, verified its signature, and applied it — confirmed by
  `currentBundleLabel` changing from `0` (the bundle baked into the APK) to the deployed release's
  real label after a relaunch.
- A second release — changed only by a banner color and a line of text — was deployed, and the
  server correctly computed and served a **489-byte binary diff** instead of the full bundle,
  since this device's current release matched the diff's base. The SDK's native diff-apply logic
  reconstructed the exact right bytes; the app relaunched showing the new "VERSION 2" banner.

This single pass — actually running the product, not just testing its parts in isolation — found
and fixed **six real, previously-undiscovered bugs** that no amount of unit testing or code review
had caught, including one critical one: the device-facing API (`/check-for-update`,
`/report-status` — the two endpoints every real mobile app actually calls) was **completely
unreachable** due to a middleware-scoping bug in how two route groups were mounted. See
[`packages/sdk-react-native/README.md`](./packages/sdk-react-native/README.md)'s "complete,
real OTA update" section for the full list and the exact fixes.

A later pass made mandatory updates and auto-check-on-launch real rather than passive: the demo
app now checks for updates on every cold start with no buttons, and a release flagged
`--mandatory` is enforced with a real, forced Android process restart behind a non-dismissable
"update in progress" UI — no manual force-stop/relaunch required. That pass caught a seventh real
bug live: an early version of the forced-restart path killed the process (`Runtime.getRuntime()
.exit(0)`) faster than Android's `SharedPreferences.apply()` could flush the just-applied release
label to disk, so the device forgot it had already updated and looped — re-downloading and
re-"applying" the same mandatory release every ~8 seconds (confirmed via `adb logcat` showing 22
process restarts in just over a minute before it was caught). Fixed by making that one write
synchronous (`.commit()`); re-verified from a clean install that it now settles after exactly one
restart. Full narrative in `packages/sdk-react-native/README.md`'s "isMandatory enforcement"
section.

A follow-up pass did the same for **non-mandatory** updates (`installMode: "on_next_restart"` —
auto-staged silently, no forced restart, applied on the next natural cold start) and found two more
real bugs, an eighth and a ninth: (1) `checkForUpdate()` used to read a bridge value RN caches once
at module init, so re-checking in the same session after staging an update reported it as newly
available all over again and re-downloaded/re-applied it in a loop — fixed with a dedicated
always-fresh native read; (2) while chasing that fix, discovered the demo app's own
`./gradlew assembleRelease` was silently skipping JS re-bundling across multiple builds in a row
(confirmed by grepping the actual bytes inside the built APK), so several "successful" builds never
actually contained the edits being tested — fixed by rebuilding with `--rerun-tasks`. Both
re-verified live from clean installs. Full narrative in `packages/sdk-react-native/README.md`'s
"on_next_restart" section.

A third pass closed feature gaps found by comparing Beacon against a competitor's own product
walkthrough video, all live-verified against the running stack (not just written and typechecked):
a reactive `<BeaconUpdaterProvider>`/`useBeaconUpdate()` hook that auto-checks on every app
foreground and exposes reactive state instead of leaving every host app to hand-roll that (exactly
what the earlier passes above built by hand, now generalized into the SDK); a standalone
`restartApp()` that decouples "stage an update" from "apply it now"; `releaseNotes`/`author` now
reach the device SDK (confirmed via a real `POST /check-for-update` call); `beacon releases
promote` copies an already-signed release into a different channel with **zero re-upload** —
verified by confirming the promoted release's hash and Ed25519 signature are byte-for-byte
identical to the source's; and per-app collaborator roles, additive to a user's org-wide role,
verified via a real second org member added to and removed from one app. Full narrative in
`packages/sdk-react-native/README.md`.

A fourth pass built the dashboard UI for the last two of those (promote, team members) plus a real
`next build` and a real logged-in browser session against the live dev server — not just typechecked
components. A "Promote to channel…" dialog on the release detail page (deliberately named to stay
distinct from that page's pre-existing, unrelated "Promote to 100%" rollout button) promoted a real
release from `production` to `staging` and landed on the new release's own page showing "promoted
from another channel" and a genuinely recomputed 28-byte diff. A new per-app Team page — linked from
the app sidebar next to Devices/Analytics — added a real second org member as `admin`, watched them
appear in the table, removed them, and watched the table return to empty. ("Buckets" from that same
competitor video turned out to already be Beacon's `channels` — see `docs/feature-comparison.md`'s
note on it rather than a new concept worth building.)

A fifth pass built a genuinely new capability most OTA platforms (Stallion's own product tour
included) don't have: **self-healing rollback**. Rolling a release back has always only changed
what the server *offers* going forward — a device that already applied the bad release had no way
back, since `check-for-update` only offers releases with a higher label than what's already
installed, and the bad release's label was already the highest around. `POST /releases/:id/rollback`
now automatically re-ships the last known-good release's exact bytes as a brand-new release at 100%
rollout the moment it rolls something back — wired into both the operator-triggered path and the
server's own crash-rate-triggered automatic rollback. Verified on a real emulator with no shortcuts:
deployed a real **mandatory** broken release (auto-applied instantly, red banner, zero taps, via the
`useBeaconUpdate()`-equivalent flow verified earlier), clicked "Rollback" in the real dashboard,
and watched the still-broken device auto-detect the recovery release on its very next check — as a
genuine 130-byte binary diff — download it, and boot back onto the last known-good banner, with no
manual redeploy anywhere in the loop. The same pass also demonstrated `staging` and `production`
channels are genuinely isolated (a staging-only release is invisible to a production-configured
device) and then used `beacon releases promote` to ship that exact tested build to production with
zero re-upload — the device picked it up as an ordinary diff-based update. It also caught one real
operational bug along the way: a server process that had been restarted with a bare `tsx watch`
instead of the `dev` script silently dropped `BEACON_LOCAL_PUBLIC_BASE_URL`, so devices got
`ConnectException`s downloading an otherwise-correct release — fixed by restarting it correctly, and
by making the server log its effective storage base URL at boot from now on so a wrong one is
obvious immediately. Full narrative in `packages/sdk-react-native/README.md`'s "Self-healing
rollback" and "Staging, then production" sections.

A sixth pass asked "what's still worth adding before testing more" and answered it two ways: a
real safety net, and a real feature completion. `packages/server/src/routes/releases.test.ts` is
new — 13 integration tests driving the actual Hono app in-process against the real local Postgres,
covering exactly the release/promote/rollback/self-heal logic the fifth pass above had only ever
verified by hand on a live emulator (real, but not repeatable, not fast, and not CI-able). And
`isReleaseAvailableToDevice` (`@beacon/core`) finally wires up the `rollout_rules` table's
`"allowlist"` type, declared in the schema since early in this project but never actually read or
written anywhere: a release can now be shipped to specific device ids — genuinely hidden from
everyone else, even at 0% rollout — before opening it to any percentage-based rollout at all.
`beacon releases allowlist add/list/remove`, verified live against the real server and covered by
an integration test proving a 0%-rollout release really is invisible to a non-allowlisted device
and really is offered to an allowlisted one. Full narrative in `packages/sdk-react-native/
README.md`'s "Automated test coverage" and "Canary/QA device allowlist" sections. A same-day
follow-up gave the allowlist a dashboard UI too (a "Canary allowlist" dialog on the release detail
page), verified live in a real browser: add-by-device-id, a count badge on the trigger button,
per-row remove, all confirmed against the real running server.

A seventh pass closed three more gaps in one go: a per-app crash-rate threshold (previously a
single hardcoded global despite `shouldAutoRollback` already accepting overrides — nothing ever
passed them), webhook notifications (previously nothing in this codebase notified anyone of
anything, on rollback or otherwise), and a scheduled rollout ramp (climb `rolloutPercentage` to a
target over a set duration automatically — no comparable tool researched for this project does
this; every one treats rollout as a number an operator edits by hand). The ramp was verified the
most rigorously: deployed a real release at 10% on the real running server, started a real
1-minute ramp to 100%, and watched a real background `setInterval` scheduler carry it through real
intermediate values (34%, then 79%) over real wall-clock time before landing exactly on 100% with
its scheduling fields cleared — no test-injected clock anywhere in that particular proof. The
webhook was verified against a real local HTTP server asserting the exact JSON payload for both a
manual and a crash-triggered rollback. Full narrative in `packages/sdk-react-native/README.md`'s
"Configurable crash-rate threshold, webhook notifications, and scheduled rollout ramp" section.

An eighth pass answered the literal question "what exactly did we change": a new "Changes" tab
(dashboard) / `beacon releases diff` (CLI) computes a real, human-readable text diff between a
release's bundle and the one it's compared against — genuinely different from the existing
`diffUrl`, which is a compressed binary patch meant for a device to apply, not for a person to
read. The first cut word-diffed the raw minified bundle text directly and, per real user feedback
after shipping it, was unusable — technically precise, but unindented single-line minified JS
word-diffed into unreadable gibberish with no line structure to anchor on. The fix: both bundles
are beautified (`js-beautify`, purely cosmetic — never touches what's stored or shipped) before
diffing, and the diff itself is now a genuine **GitHub-style line diff** (`diff`'s
`structuredPatch` — real hunks with line numbers and a few lines of context, the same algorithm
behind `git diff`) with word-level highlighting inside each changed line, matching exactly how
GitHub's own diff view reads. Verified live on two real, independently-minified ~1 MB Metro
bundles from this session's own demo app, via both the CLI and the dashboard, after the rework:
the diff now renders with real line numbers either side, `@@ -37091,7 +37091,7 @@`-style hunk
headers, and correctly isolates the *exact* real change — a banner color (`#0d9488` → `#ea580c`)
and a banner string (`"VERSION 15 (GOOD)"` → `"VERSION RAMP TEST"`) — as the highlighted words
within their line, indistinguishable in shape from a diff of readable source.

Immediately after that fix landed, the obvious follow-up request was GitHub's other diff tab:
which *files* changed? A release bundle doesn't retain original file paths at all (Metro's release
serializer strips them — confirmed against this project's own real bundles: zero of 542 modules
carried a name argument), but it does retain real module boundaries, so a new "Files" tab (CLI:
`beacon releases files`) partitions the same diff by Metro's own module id — the closest thing to
a "file" that's actually left — listing only modules that differ, GitHub-PR-style, each with its
own collapsible per-module diff. Verified on the same real bundles: asking for "Files changed"
correctly returned exactly one file, `Module #516`, `+25 -25`, matching the whole-bundle stat line.
Documented honestly rather than oversold: module ids can shift across builds that add new
dependencies (they're assigned by build order, not a stable path hash), so the server detects when
that looks likely and surfaces a warning instead of presenting renumbering noise as real changes.
Full narrative in `packages/sdk-react-native/README.md`'s ""Files changed" — the same diff, per
file" section.

The user's very next request cut straight through the module-id workaround: they didn't want the
closest available proxy for a file, they wanted the actual file — `App.tsx`, real code, the way
GitHub shows a pull request. That's genuinely not recoverable from the bundle at all (Metro throws
the paths away before the bundle ever leaves the build), so a new "Source" tab (CLI: `beacon
releases source`) gets it from the only place it still exists: the machine that ran `beacon
deploy`. The CLI now best-effort captures `git rev-parse HEAD` and, when the previous release's
commit is still available locally, a real `git diff` — uploaded alongside the bundle, never
computed or guessed server-side. Deliberately **not** a live call to a hosted git provider's API:
that would mean this self-hosted server storing a token to your git host and reaching out to it on
every page load, which is exactly the kind of thing this project's own "nothing calls home"
positioning argues against — a local diff captured once at deploy time needs no token and works
with any git host, or none. Verified live end to end on a real two-commit git repository built for
this pass: `beacon deploy` from that checkout captured the commit and diff with no flags needed,
and both the CLI and the dashboard's new "Source" tab rendered the real file list — `App.tsx`
Modified `+2 -2`, a brand-new `components/Header.tsx` Added `+10 -0` — real TSX, real indentation,
real imports, the same banner-color/text edit highlighted at the word level. Honest limitation
stated up front: this needs the previous commit reachable locally, which a shallow CI clone
(`actions/checkout`'s depth-1 default) commonly won't have — `computeSourceDiff` says so plainly
rather than silently showing nothing. Full narrative in `packages/sdk-react-native/README.md`'s
"Real source diff — the actual React Native code, not the bundle" section.

A ninth pass closed several smaller gaps found the same way as everything above — using the
product and noticing what was missing, not planning it upfront: "Changes"/"Files" can now diff a
release against *any* other release of the app (any channel — e.g. "what's different between
staging and production right now"), not just the one auto-picked; the scheduled rollout ramp and
the crash-rate auto-rollback now actually talk to each other (a ramp mid-climb correctly cancels
itself if crashes spike, instead of climbing straight through an active incident); a new "Project
Files" tab browses the *entire* project at a release's commit, not just what changed, for releases
deployed with `beacon deploy`; a real second-person approval gate (`channels.requireApproval`,
`pending_approval` status, a self-approval guard) makes "review before it ships" enforceable, not
just a convention; every uploaded bundle is scanned for accidentally-committed secrets (AWS keys,
private key blocks, ...) before it ships, blocking on a high-severity match unless explicitly
overridden; releases can be scheduled to activate automatically at a future time instead of
requiring someone to come back and flip a switch; and an audit log now records who did what, when
— rollbacks, approvals, config changes — distinguishing a real person's action from a system one
(a crash-triggered rollback, a scheduled activation) rather than treating both the same.

A tenth pass changed something more structural than a feature: Beacon is no longer fixed to
Postgres. The prompt was direct — self-hosting shouldn't force you onto a database you don't
already run, the same "bring your own storage" flexibility `packages/providers` already gives
bundle storage should extend to the database underneath it. `BEACON_DB_DRIVER` now picks between
three structurally identical schemas (`packages/db/src/schema/postgres.ts`, `mysql.ts`,
`sqlite.ts` — same table names, same columns, same relations, verified by construction rather than
assumed), each translating the same design decisions into that dialect's own column types:
application-generated UUID primary keys instead of database-generated ones (so MySQL, which has no
`RETURNING` clause, never needs one — every insert/update that used to destructure `.returning()`
now goes through a small dialect-aware helper in `packages/db/src/portable.ts` instead), enum
columns as plain validated `text` instead of native Postgres enums (no real enum type exists in
SQLite, and MySQL's differs enough that maintaining three genuinely different enum mechanisms
wasn't worth it for what was already secondary defense-in-depth over the zod validation at the API
boundary), and millisecond-precision timestamps explicitly configured on all three (both MySQL's
`DATETIME` and SQLite's integer-timestamp mode silently default to *zero* sub-second precision —
found via a real test failure, not inspection: two audit-log rows written in the same second
sorted unpredictably once neither database could tell which came first). **Verified live, not just
typechecked**: the same 39-test integration suite that already covered releases, promotion,
self-healing rollback, canary allowlists, approval gates, secret scanning, scheduled releases, and
the audit log — unchanged — passes identically against a real Postgres (including a real
in-place migration of this session's own live dev database, `uuid`/enum columns converted to
`text` with every row's data and every foreign key intact), a real MySQL 8 container, and a real
SQLite file, each migrated from a genuine `drizzle-kit generate` and applied via a driver-aware
`packages/db/src/migrate.ts`. A `pnpm --filter @beacon/db run test-connection` command verifies a
connection string actually works before committing to it in production.

An eleventh pass followed directly from feedback on that database work: a settings page that only
*describes* the active database wasn't enough — "it doesn't allow a user to connect the db on the
UI" — so the dashboard's "Database" page now has a real "Connect a database" form, both on the UI
and, per the same feedback ("both on ui and cli"), a matching `beacon db` CLI command group hitting
the identical routes: pick a driver, paste a connection string, hit "Test connection"
(which actually opens it — `postgres`/`mysql2`/`better-sqlite3`, live, ephemeral, nothing persisted
on failure) and only then "Save," which stores it AES-256-GCM-encrypted at rest. That storage is
deliberately a generic, `kind`-discriminated `credentials` table (`packages/db/src/schema/*.ts`),
not a `db_connections`-only one — a real credential vault meant to be reused the moment the next
integration (GitHub, Slack, whatever) needs somewhere to keep a secret, not a one-off for this
feature. Saving a connection still doesn't hot-swap the running server's own database — a live
process can't safely replace its own connection pool out from under itself, and this dashboard is
itself served by whichever database is currently active — so making a saved connection the active
one still means setting `BEACON_DB_DRIVER`/`DATABASE_URL`, migrating, and restarting, exactly as
before; the page says so plainly rather than implying otherwise. The same pass added live
visibility into the database itself, per a direct follow-up ask ("show what the schema looks like
and migrations applied, we need to track those"): a schema browser reading real tables and columns
back from the database's own catalog (`information_schema` on Postgres/MySQL, `PRAGMA table_info`
on SQLite — not the TypeScript source, which could in principle drift from what's actually been
applied) and a migrations history reading Drizzle's own `__drizzle_migrations` tracking table.
Also `beacon db list`/`schema`/`migrations` read the exact same live data as their dashboard tabs.
**Verified live**: created and deleted a real saved connection through both surfaces — the actual
browser UI and `beacon db connect`/`list`/`remove` — confirming a connection saved from one shows
up identically in the other; confirmed the stored `encrypted_payload` is genuine ciphertext with no
trace of the plaintext password when queried directly; confirmed the delete route is scoped to the
caller's own org (an authorization bug caught and fixed before it shipped); confirmed both the
dashboard tabs and `beacon db schema`/`migrations` render this repository's real 13 tables and all
10 real applied migrations; and confirmed the row count in the live database returns to zero after
removing every test credential from both surfaces.

A twelfth pass rebuilt the credential vault's foundation, again from direct feedback — this time on
the *shape* of the whole thing, not just the UI: "decouple everything... there are two dbs here,
one for System (UI + API) then Server the service we are providing the OTA bundling." That's a
real, better architecture than what the eleventh pass shipped, which hot-swapped one *shared*
database — auth, orgs, AND release data together — behind a fairly involved Proxy mechanism just to
let an operator plug in a database for their release history. This pass splits that into two
genuinely separate databases instead: a **System DB** (`packages/db/src/schema/system/*.ts` —
organizations, users, api keys, the credential vault itself), fixed at deploy time exactly like
every Beacon database before this, because nothing about it needs to change while the server runs;
and a **Bundling DB** (`schema/bundling/*.ts` — apps, channels, releases, devices, rollout data),
which is what the credential vault, the dashboard's "Activate" button, and a new `beacon setup`/
`beacon db activate` CLI pair are actually for. Cross-database columns (`apps.orgId`,
`releases.createdByUserId`, `auditLog.actorUserId`, ...) are now honest soft references — plain
columns, no FK, since a real foreign key can't span two physical connections — with every route
that used to join across them (author names, app-member names, audit-log actor names) doing a
second, explicit query against the System DB and merging in application code instead.

This also finally answers the question that exposed the old design's flaw in the first place —
"which button connects the *whole* system?" — with "neither, on purpose": nothing should ever
hot-swap the System DB, so a **setup wizard** now covers a genuinely fresh install instead (no
Bundling DB connected yet is a real, honest state — probed live at boot via `select 1 from apps
limit 1`, not inferred from an env var being set, since `DATABASE_URL` always has a default). The
dashboard replaces its entire shell with a connect-and-activate form until that probe passes;
`beacon setup connect` does the same from a script, for a Docker entrypoint or CI. Once connected,
"Activate" on any saved credential (dashboard or `beacon db activate`) tests it again, migrates
it, and swaps the server's live connection over — no restart — via a from-scratch mechanism kept
from the eleventh pass's design but properly scoped down to just the Bundling DB's smaller table
set, where a switch has zero blast radius on anyone's login session.

**Verified live, on all three dialects, not just Postgres**: generated and applied 6 fresh
migrations (System × Postgres/MySQL/SQLite, Bundling × the same three) against real throwaway
databases, confirmed zero foreign keys exist on `apps` in the Bundling DB (the soft-reference design
actually took), then ran the *same* 39-test integration suite — unchanged except one 5ms test-timing
hardening for a same-millisecond audit-log ordering tie that only genuinely fast local SQLite could
ever trigger — against Postgres, a real MySQL 8 container, and real SQLite files, all 39 passing on
every one. That pass caught a real, previously-shipped-but-never-actually-exercised bug along the
way: drizzle's SQLite dialect has no `.execute()` method (only `.all()`/`.get()`/`.run()`), so the
schema/migrations introspection endpoints — added two passes ago, tested live only against Postgres
— would have 500'd the instant an operator's Bundling DB was SQLite; fixed and confirmed working
across all three. Also live-verified end-to-end in the real browser and the real CLI: activated a
saved credential against the running dev server with zero downtime and all existing data intact,
confirmed a connection saved from the dashboard shows up in `beacon db list` and vice versa.

A thirteenth pass actually walked the fresh-install flow end to end in a real, fully isolated
instance (separate ports, separate System DB, a genuinely never-migrated Bundling DB — the real dev
environment was never touched) and found the previous pass's setup UX was backwards: a full-screen
"setup wizard" gated the *entire* dashboard, including login, behind a Bundling DB being connected
first — so a brand new operator couldn't even create their admin account until they'd already
solved the database question. The actual desired flow is simpler and more ordinary: register and
log in regardless (System DB only, unaffected either way), see a real, honest empty state on the
Apps page distinguishing "no database connected yet" from "no apps created yet" (they look
identical from a raw 503 if you don't check for it), connect one from Settings → Database exactly
like an already-running instance would, and have the whole dashboard genuinely reload once activated
so every already-fetched screen — the sidebar's app list included — reflects the newly-live
database. Removed the blocking setup gate entirely in favor of that. **Verified live**, actually
registering a brand new organization against a real empty instance, in the real browser: signup
worked immediately with no database connected, the Apps page correctly read "No database connected
yet" (not the misleading "No apps yet"), connecting and activating a fresh SQLite Bundling DB from
Settings reloaded the dashboard and the Apps page flipped to the real "No apps yet" state, and
creating an app, then shipping a real signed release to it, both worked exactly as they do on an
already-configured instance.

**Phase 2 of the roadmap** ("decouple everything" → System/Bundling split, then a setup wizard,
then version control) added real GitHub integration — a genuine OAuth App connection, not a pasted
personal access token. Settings → Integrations → GitHub starts the standard "Authorize Beacon"
handshake; the resulting access token lands in the same encrypted credential vault the database
connections already use (`kind: "github"`, see `enums.ts`), one connection per org, reconnecting
replaces it. Once connected, any app can link to a specific repo (a searchable picker backed by the
account's real repos, `GET /user/repos`), and from then on, any release with a `commitSha` —
already captured locally at deploy time by `beacon deploy`'s own `git diff` — shows real commit
detail fetched live from GitHub: who actually committed it (their real GitHub identity and avatar,
not just whatever name their local git config had), the full message, and a genuine link to the
commit on GitHub. This sits alongside the existing local `git diff` capture (Source tab), not in
place of it — one answers "what changed" from a diff taken at deploy time with no hosted API calls
at all; the new piece answers "who, and where," from the provider itself.

**Verified live end-to-end, no shortcuts**: registered a real GitHub OAuth App, wired its client
ID/secret in as server-side env vars (the secret never reaches the browser — the token exchange
happens entirely server-side), clicked through the actual GitHub authorize screen in a real logged-
in browser, and confirmed the connection landed — `login: "skhumbuzo-bembe"` — both in the dashboard
and via a direct API call. Queried the live database directly to confirm the stored access token is
genuine AES-256-GCM ciphertext, no trace of the real token. Linked a real app to this very
repository (`skhumbuzo-bembe/beacon-ota`) through the dashboard's live repo picker, deployed a test
release carrying this session's own actual commit SHA, and confirmed the commit card rendered the
real, correct commit message, author, avatar, and a working link back to GitHub — then rolled that
test release back to keep the demo data clean. Also caught and fixed one real dev-only hiccup along
the way (a stale webpack chunk after a hot-reload broke the callback page's first load) by simply
retrying — confirmed it wasn't a logic bug by checking the exchange had never actually reached the
server the first time. Re-ran the full 39-test suite against fresh Postgres, MySQL, and SQLite
Bundling DBs with the new `apps.github_owner`/`github_repo` columns in place — all passing on every
dialect, same as always.

**Phase 3 of the roadmap** ("...we need to have an integration to CI/CD to make this more
enterprise") added push-to-deploy: a pipeline runs `beacon deploy` after code merges, using a new
`scope: "ci"` API key instead of a human's login session — distinct from an engineer running
`beacon deploy` themselves, which still works unchanged. The scoping decision was made deliberately
narrow, not as an oversight: a CI key can create releases on `/channels/*` and nothing else — it
can't list apps/channels by slug (`beacon deploy` gained `--channel-id <uuid>` specifically so a CI
key can still deploy without that), and it can't approve, reject, promote, or adjust the rollout of
any release via `/releases/*`. That last exclusion matters for a real reason: `POST
/releases/:id/approve` refuses to let a release's own creator approve it
(`createdByUserId === session.userId`), and a CI-created release has `createdByUserId: null` — no
session ever made it — so a CI key allowed anywhere near that route could approve *any* pending
release, itself included, silently defeating the whole point of `channels.requireApproval`. Every
CI-created release is still visibly marked in the audit log
(`metadata: { deployedVia: "ci", ciKeyName }`), so "what shipped this" stays answerable with no
human session involved. `beacon apps api-keys create/list/revoke` (CLI) and Settings → API keys
(dashboard) manage these keys; `resolveConfig()`'s layering was extended so `BEACON_API_TOKEN` (an
env var, exactly what a pipeline secret becomes) is checked ahead of `~/.beacon/config.json`,
specifically so a self-hosted runner sharing a filesystem with someone's interactive
`beacon login` still deploys as the pipeline, never as whoever logged in last on that machine.
`beacon deploy` also now defaults `--description` to the current commit's own subject line
(`git log -1 --pretty=format:%s`) when not given one, so a CI-triggered release list reads like a
real changelog with zero extra flags — one commit, one release, one line each.

**Verified live end-to-end, no shortcuts**: created a real `scope: "ci"` key against the running
dev server, then ran `beacon deploy --channel-id <uuid> --bundle ... --rollout 25` with
**zero stored login state** — only `BEACON_API_TOKEN` set inline — and watched it succeed,
capturing this session's own real commit SHA and defaulting its description to that commit's real
subject line. A direct API call confirmed the created release's `createdByUserId` and the audit
log's `actorUserId` are genuinely `null` (not a missing-data bug — there's no session to attribute
it to), and the audit entry's `metadata` correctly recorded `{ deployedVia: "ci", ciKeyName:
"GitHub Actions CI" }`. Two new integration tests lock this in: a CI key can deploy with no session
at all, and — enforced in both directions — a device-scoped key cannot deploy and a CI-scoped key
cannot hit the device-facing `/check-for-update` endpoint. [`examples/ci-cd`](./examples/ci-cd)
has a real, runnable GitHub Actions workflow plus a written explanation of the security boundary
above; nothing about the CLI or the token model is GitHub-specific (any CI platform that runs a
Node CLI and sets an env var works the same way), though only the GitHub Actions path has actually
been run in this project — that's an architectural claim about the other platforms, not a
per-platform verification.

This pass also caught a real, latent migration bug that had nothing to do with CI/CD directly —
found only because verifying the new `apiKeys.scope` column meant re-running migrations against a
genuinely fresh throwaway database, not just the already-migrated real dev one. System and Bundling
default to the *same physical database* in dev (see `systemClient.ts`'s doc comment), and drizzle's
migrator tracks "already applied" with a single shared table, comparing each migration's
generated-at timestamp against the newest one it's ever seen — not a per-migration hash lookup.
Because this phase's System migration (`apiKeys.scope`) was generated after every existing Bundling
migration, running `beacon setup`/`pnpm db:migrate` on a **brand-new** shared-database install
would silently create every System table and **zero** Bundling tables, with no error at all — the
migrator saw System's newer timestamp as its watermark and treated every older Bundling migration
as already handled. This never surfaced on this project's own real dev database purely because of
lucky ordering (Bundling had already been migrated in an earlier pass, before this phase's System
migration ever existed), but it would have broken every genuinely fresh install from this point
on. Fixed by giving System and Bundling their own independent migration-tracking tables
(`__drizzle_migrations_system`/`_bundling`, plus separate `drizzle_system`/`drizzle_bundling`
schemas on Postgres) — matching what `migrate.ts`'s own doc comment already claimed was true —
verified by reproducing the exact failure on a fresh throwaway MySQL database (System tables only,
Bundling silently empty), fixing it, then confirming a fresh SQLite *and* a fresh MySQL database
both get all 13 tables in one `db:migrate` run, and re-running the full 41-test suite against
fresh Postgres, MySQL, and SQLite databases besides. The real dev database itself needed a small
one-time backfill (recording its already-applied migrations' real hashes under the new table
names) to keep working without replaying `ALTER TABLE` statements that would now hit
already-existing columns — confirmed by re-running `pnpm db:migrate` against it afterward with
zero errors.

A same-day follow-up gave Phase 3 dashboard parity — before this, a CI key could only be created
via the CLI, and a CI-deployed release showed the same blank `—` author as any other null-author
case (a crash-triggered auto-rollback, say). Settings → API keys now has a real Scope selector
(Device / CI-CD) with scope-specific guidance in both the create dialog and the one-time key-reveal
dialog, plus a Scope column in the table; the release table and detail page now render
`CI · <key name>` instead of a bare dash for any release a CI key created, via a new `ciKeyName`
column added directly to `releases` (its own small migration, generated and verified on all three
dialects the same way as everything else this phase). While live-verifying that column actually
reached the client, a second, unrelated pre-existing bug was found and fixed in the same pass: the
release detail page's self-approval guard (disabling Approve/Reject for a release's own creator)
compared against `release.createdByUserId`, a field the server's `attachAuthorName(s)` helper had
always stripped from the response — so the dashboard's guard was silently dead code the whole time
(never a security hole; the server's own approve/reject routes independently re-check the real
database row). Fixed by computing a boolean `authorIsSelf` server-side, before `createdByUserId`
is stripped, and typing it out of the client-facing `Release` shape entirely rather than leaving a
field that's always `undefined` at runtime. **Verified live**: created a real CI key from the
dashboard (not just the CLI), deployed a real release with it, and watched the release table and
detail page both render the `CI · <key name>` badge correctly; confirmed a normal human-created
release still renders its author name unaffected. Re-ran the full 41-test suite against fresh
Postgres, MySQL, and SQLite once more with the new column in place.

**Phase 4 of the roadmap** built the in-app QA version-switcher — an SDK-side modal letting a
tester preview a not-yet-rolled-out release from inside the running app itself, closing a gap the
codebase had flagged but never finished: `qa_test_sessions` and the dashboard's Test Lab tab (create
a session, mark pass/fail) existed from early in this project, and `qaSessions.ts`'s own doc comment
always described "the RN SDK's 'preview' mode" as the intended companion — but that preview mode
never actually existed. Rather than build something parallel, this reuses what was already there:
creating a QA session now also allowlists that tester's device (the same canary allowlist mechanism
a phase before this one built for percentage-rollout bypass), and three new device-facing endpoints
(`packages/server/src/routes/qaPreview.ts`) let a device list its own invitations, fetch the exact
invited release regardless of rollout percentage, and report its own pass/fail verdict — with no
"browse every release" capability added anywhere, by design: a device can only ever see a release it
has a real invitation for. `BeaconUpdater.listQaPreviews()`/`.fetchQaPreview()`/`.submitQaFeedback()`
wrap those routes, and `<BeaconQaSwitcherModal>` is a ready-made in-app UI on top of them, demoed in
`examples/react-native-app`.

**Verified live end-to-end against the real running server**: deployed a real release at 0%
rollout, invited a real device via the dashboard's actual session-creation route, and confirmed
directly against the database that doing so alone created the allowlist entry — no separate step.
Using a real device API key: the invited device saw exactly its one invitation and could fetch the
real bundle URL/hash for it; an uninvited device got a 403 on fetch and, separately, a completely
ordinary "no update available" from a normal check-for-update on the same channel — proving the QA
path is additive, not a change to the main one; feedback was refused for a device impersonating a
different tester and accepted for the real one, and showed up immediately in the dashboard's Test
Lab tab as the same row, not a shadow copy. Three new integration tests, 44 total (up from 41),
re-verified passing on fresh Postgres, MySQL, and SQLite — no new migrations needed anywhere, since
the tables this reused already existed. Full narrative in `packages/sdk-react-native/README.md`'s
"QA version-switcher modal" section — including a follow-up pass, immediately below, that took the
"not exercised on a real device" caveat this paragraph originally carried and actually closed it.

A same-day follow-up did exactly that: built and ran the SDK on a **real physical Android phone**
(Samsung Galaxy A14, `SM-A145F`, Android 15) over USB, not an emulator — the first genuinely new
device this project has tested against since the emulator-only Android passes earlier in this
README. Getting there surfaced two real, previously-unencountered environment issues, both now
fixed at the root cause rather than worked around per-machine:

1. **Gradle's dependency-accessors cache deterministically failed to build on Windows** the moment
   this session's own dev shell (Git Bash) launched `gradlew`, with `Could not move temporary
   workspace ... to immutable location` on every single attempt — not a flaky race, a 100%
   reproducible failure, and one that survived clearing every cache directory and killing every
   stray Gradle daemon in between retries. Fixed by disabling Gradle's virtual filesystem watcher
   (`--no-watch-fs`) — consistent with the watcher holding a file handle open on the just-created
   temp directory for just long enough to make Windows' atomic rename fail, something POSIX
   filesystems tolerate but NTFS doesn't. A real Windows-specific gotcha worth knowing about for
   anyone building this SDK's Android module from a Windows machine.
2. **Metro couldn't resolve the workspace packages at all once linked into a real consumer app** —
   three compounding issues, each hit and fixed in turn: `npm install <local path>` creates a
   Windows *Junction* for a local dependency, which Metro doesn't follow without
   `resolver.unstable_enableSymlinks`; pnpm (this monorepo's package manager) doesn't hoist
   transitive dependencies the flat way Metro's hierarchical lookup expects, needing an
   `extraNodeModules` fallback to the consuming app's own `node_modules`; and `@beacon/shared`'s
   TypeScript source uses NodeNext-style explicit `.js` import specifiers (`export * from
   "./types.js"`) that Metro resolves literally instead of mapping to the real `.ts` file, needing a
   custom `resolveRequest` retry. None of this is Beacon-specific — it's the standard friction of
   linking a pnpm-workspace TypeScript package into a plain Metro app — but it had never actually
   been hit before because every prior native pass used a from-scratch scaffold with the SDK linked
   the same way, on the same machine, in the same session, so the cache was always already warm.

**Verified live, the genuine end-to-end product, on that real device**: deployed a real Ed25519-
signed release via the CLI, tapped "Check for update" in a real running debug build, watched a real
download progress bar, watched real on-device "Verifying signature and applying…" (the actual
Ed25519 verification from `src/ed25519.ts` running against the real public key), and confirmed
success two independent ways — the server's own `deploymentEvents` recorded the full real lifecycle
(`check` → `download_start` → `download_complete` → `apply_success`, zero failures) and the
*device's own persisted native state* (`getCurrentBundleLabel()`, read from disk, independent of
anything Metro serves) correctly advanced to the new release's label. Also caught and fixed one
more real, environment-specific bug along the way: the local-fs storage provider's public base URL
was still set to `10.0.2.2` (the Android *emulator's* special host-loopback alias) from an earlier
session's emulator-only testing — meaningless to a real device, which timed out trying to reach it.
Fixed by switching to plain `localhost` paired with `adb reverse tcp:4000 tcp:4000`, which (unlike
the emulator-only magic alias) works identically for a real device or an emulator.

The same real device also ran `<BeaconQaSwitcherModal>` — this pass's first-ever execution of that
component anywhere outside a typechecker, closing the honest gap the paragraph above used to carry.
An operator-created QA invitation appeared correctly in the real modal's list (`#2 · production`,
real description, "Pending" status); "Report result" → "Looks good" submitted real feedback that
landed in the database as `status: "passed"` on the exact same row the dashboard's Test Lab tab
reads — confirmed by querying the API directly afterward, not assumed from the UI alone.

## Honest limitations

- **iOS has not been run live** — its native module is build-verified via
  [`.github/workflows/verify-ios-sdk.yml`](./.github/workflows/verify-ios-sdk.yml) (a real GitHub
  Actions macOS runner; took four iterations to go green — see that workflow's commit history),
  but actually applying an update on a simulator/device needs a real Mac, unavailable in this
  environment. iOS's Brotli decompression pod is also still not wired up (Android's is, confirmed
  resolving and linking).
- `packages/server` has unit tests for its DB-independent logic (password hashing, API keys) plus
  a real, docker-compose-backed integration suite for release/promote/rollback/self-heal/allowlist
  (`packages/server/src/routes/releases.test.ts`, driving the actual app in-process against a live
  Postgres). `auth.ts`, `apps.ts`, `orgs.ts`, and `qaSessions.ts`'s routes still have no equivalent
  coverage — only manual testing (and, for auth/apps, the dashboard's real login/app-creation flow
  exercised live) — a good next step is extending the same pattern to those.
- No hosted/managed offering — this is self-hosted only, by design.

## License

[MIT](./LICENSE)
