# Beacon — architecture & interface contract

Beacon is a self-hosted, open-source OTA (over-the-air) update platform for React Native.
It starts from Hot Updater's model (self-hosted, plugin-based storage, CLI-first) and adds
Stallion's differentiators: binary-diff patch updates, gradual rollout with adoption
tracking, crash-aware auto-rollback, real-time analytics, bundle signing, and a QA test
sandbox — behind a modernized dashboard.

This file is the single source of truth for cross-package contracts. Every package
(`cli`, `server`, `dashboard`, `sdk-react-native`) must conform to the types in
`packages/shared/src/types.ts` and the DB schema in `packages/db/src/schema.ts` — do not
redefine these shapes locally; import them.

## Monorepo layout

```
beacon-ota/
├── packages/
│   ├── shared/     # zod schemas + TS types shared by every package (source of truth)
│   ├── core/       # pure logic: semver targeting, rollout bucketing, bsdiff/bspatch,
│   │                 ed25519 signing, AES-256-GCM, crash-aware rollback evaluator
│   ├── db/         # drizzle-orm schema + migrations + typed client (Postgres)
│   ├── server/     # Hono API: dashboard API (JWT) + device-facing API (API key)
│   ├── cli/        # `beacon` CLI (bin), talks to server's dashboard API
│   ├── providers/  # storage backends: s3, cloudflare-r2, supabase, firebase, local-fs
│   └── sdk-react-native/  # RN client SDK: JS API + iOS(Swift)/Android(Kotlin) native modules
├── apps/
│   └── dashboard/  # Next.js 15 App Router + Tailwind v4 + shadcn/ui
├── examples/
│   └── react-native-app/  # minimal RN app wired to the SDK, for manual verification
└── docs/
```

## Data model (packages/db/src/schema.ts, Postgres via drizzle-orm)

- `organizations(id, name, slug, created_at)`
- `users(id, org_id, email, name, password_hash, role[owner|admin|member], created_at)`
- `api_keys(id, org_id, name, key_prefix, key_hash, created_at, last_used_at, revoked_at)`
- `apps(id, org_id, name, slug, platform[ios|android|both], bundle_id, signing_public_key, created_at)`
- `channels(id, app_id, name, created_at)`  — e.g. production/staging/dev
- `releases(id, channel_id, label int (monotonic per channel), target_app_version (semver range),
  bundle_url, bundle_hash sha256, bundle_size, diff_from_release_id nullable, diff_url nullable,
  diff_size nullable, signature, is_mandatory bool, rollout_percentage 0-100, status
  [active|paused|rolled_back|disabled], description, created_at, promoted_at)`
- `devices(id, app_id, device_id (client uuid), platform, app_version, os_version,
  first_seen_at, last_seen_at, current_release_id)`
- `deployment_events(id, release_id, device_id, event_type
  [check|download_start|download_complete|apply_success|apply_fail|rollback_auto|
  rollback_manual|crash_detected], metadata jsonb, created_at)` — feeds adoption charts,
  crash rate, and the auto-rollback evaluator
- `rollout_rules(id, release_id, rule_type[percentage|allowlist|custom_key], config jsonb)`
- `qa_test_sessions(id, release_id, tester_device_id, status, feedback, created_at)`

## API contract (packages/server, Hono, base path `/api/v1`)

Dashboard API (JWT bearer, org-scoped):
- `POST /auth/login`, `POST /auth/signup`, `POST /auth/refresh`
- `GET/POST /apps`, `GET/PATCH/DELETE /apps/:id`
- `GET/POST /apps/:appId/channels`
- `GET/POST /channels/:channelId/releases` (create = upload bundle → server computes
  diff vs previous release, signs it, stores via the configured provider)
- `PATCH /releases/:id` (rollout_percentage, status transitions)
- `POST /releases/:id/rollback`
- `GET /releases/:id/analytics` (adoption curve, crash rate, install success rate)
- `GET /apps/:appId/devices`
- `POST /apps/:appId/api-keys`, `DELETE /api-keys/:id`
- `GET /orgs/me`, `POST /orgs/me/members`
- `GET/POST /releases/:releaseId/qa-sessions`, `PATCH /qa-sessions/:id` (status: pending/passed/failed)

Device API (header `X-Beacon-Key`, called by the RN SDK):
- `POST /check-for-update` `{ appId, channel, currentVersion, currentLabel, deviceId, platform }`
  → `{ updateAvailable, release?: { label, bundleUrl | diffUrl, hash, signature, isMandatory } }`.
  Rollout gating: `assignRollout(deviceId, releaseId, percentage)` from `packages/core` — a
  stable `sha256(deviceId + releaseId) % 100 < percentage` bucketing so a device's inclusion
  never flips as rollout ramps up.
- `POST /report-status` `{ deviceId, releaseId, event, metadata }` — a `crash_detected` event
  runs `shouldAutoRollback()` (packages/core) against the release's recent event window and,
  if the crash rate crosses threshold, flips the release to `rolled_back` server-side.

## Core package (packages/core) responsibilities

- `matchesRange(appVersion, targetRange)` — semver targeting
- `assignRollout(deviceId, releaseId, percentage)` — deterministic rollout bucketing
- `createBundleDiff(oldBuf, newBuf)` / `applyBundlePatch(oldBuf, patchBuf)` — bsdiff/bspatch
- `signBundle(privateKey, buf)` / `verifyBundle(publicKey, buf, signature)` — Ed25519
- `encryptAESGCM` / `decryptAESGCM` — optional at-rest encryption
- `shouldAutoRollback(events[])` — crash-aware rollback threshold evaluator

## CLI (packages/cli, bin `beacon`)

`init`, `login`, `apps create|list`, `channel create|list`, `deploy --app --channel --bundle
<path> --version <semver> [--rollout N] [--mandatory]`, `rollout set <releaseId>
<percentage>`, `rollback <channel>`, `keygen`, `whoami` — all calling the dashboard API.

## Dashboard (apps/dashboard)

Next.js 15 App Router, Tailwind v4, shadcn/ui, recharts, cmdk, sonner. Dark-mode-first.
Routes: `/login`, `/`, `/apps/[appId]`, `/apps/[appId]/channels/[channelId]`,
`/apps/[appId]/channels/[channelId]/releases/[releaseId]` (adoption chart, crash rate, diff
savings, rollout slider, promote/rollback, QA test-lab tab), `/apps/[appId]/devices`,
`/apps/[appId]/analytics`, `/settings/team`, `/settings/api-keys`.

## RN SDK (packages/sdk-react-native)

JS: `checkForUpdate()`, `downloadUpdate(release, onProgress)`, `applyUpdate(release,
{installMode})`, `getCurrentVersion()`, boot-time crash-aware rollback check. Native:
`NativeBeaconUpdater` TurboModule spec + Swift (iOS) / Kotlin (Android) implementations that
apply bspatch patches, swap the active bundle, and auto-revert to the last-good bundle if the
app crashes within N seconds of boot on a newly-applied release (checked before JS loads).

## Feature-parity checklist vs Stallion

See `docs/feature-comparison.md`.
