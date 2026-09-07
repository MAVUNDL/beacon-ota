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
| [`packages/cli`](./packages/cli) | The `beacon` CLI — login, apps, channels, deploy, rollout, rollback, releases, keygen |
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

## Honest limitations

- The RN SDK's **Android** native module (Kotlin) has been through a real, from-scratch Gradle
  build against a scaffolded RN 0.87.1 project — it compiles clean (zero warnings) and produces a
  real `.aar`. That build caught and fixed two genuine bugs (a `"type": "module"` vs.
  `react-native.config.js` mismatch that silently broke autolinking, and a Windows
  `local.properties` path-escaping gotcha). **It has since gone further**: run live on a real
  Android emulator via a small smoke-test app, with every public SDK method invoked for real —
  `configure()`, `getCurrentVersion()` (returning real native data), `checkForUpdate()` (which
  resolves the native device id before failing at the network layer, since no real server was
  running — the expected and correct outcome), `notifyAppReady()`, and
  `flushPendingCrashReport()` all executed successfully against the actual compiled Kotlin module.
- The **iOS** native module (Swift) builds — via
  [`.github/workflows/verify-ios-sdk.yml`](./.github/workflows/verify-ios-sdk.yml), a GitHub
  Actions job on a real macOS runner (no Mac was available locally to build this on directly). It
  took four iterations to go green: an outdated default Xcode on the runner, a missing `import
  React` that caused 48 cascading errors, three methods needing `override` because
  `RCTEventEmitter` already implements them, and a parameter-type mismatch on `removeListeners`
  that an *earlier* fix attempt itself guessed wrong before the real compiler error corrected it.
  Unlike Android, iOS has only been build-verified, not run live — that needs a real Mac +
  simulator/device, still unavailable in this environment. See
  [`packages/sdk-react-native/README.md`](./packages/sdk-react-native/README.md) for the full
  account of both platforms' verification, including real Metro/Babel integration requirements
  that surfaced along the way (a locally-linked package must not be a symlink into a
  Metro-watched project, plus small `metro.config.js`/`babel.config.js` additions any consuming
  app needs).
- **What's still not covered**: the actual download → decompress → patch-apply flow against a
  real server (needs a live Beacon deployment to serve a real release), and iOS running live at
  all. iOS's Brotli decompression pod is also still not wired up (Android's is, and confirmed
  resolving/linking).
- `packages/server` has unit tests for its DB-independent logic (password hashing, API keys) but
  no integration tests against a live Postgres yet — a good next step is `testcontainers` or a
  docker-compose-backed test suite.
- No hosted/managed offering — this is self-hosted only, by design.

## License

[MIT](./LICENSE)
