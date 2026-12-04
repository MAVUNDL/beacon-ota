<div align="center">

# 🛰️ Beacon

**Self-hosted over-the-air (OTA) updates for React Native.**

Ship JavaScript bundle updates straight to your users' devices — with binary-diff patches,
gradual rollouts, signed bundles, and crash-aware automatic rollback — from infrastructure you own.

![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)
![Node](https://img.shields.io/badge/node-%3E%3D20-339933?logo=node.js&logoColor=white)
![pnpm](https://img.shields.io/badge/pnpm-workspace-F69220?logo=pnpm&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-5-3178C6?logo=typescript&logoColor=white)
![React Native](https://img.shields.io/badge/React%20Native-SDK-61DAFB?logo=react&logoColor=black)

[Features](#-features) · [Architecture](#-architecture) · [Quickstart](#-quickstart) ·
[SDK](#-react-native-sdk) · [CLI](#%EF%B8%8F-cli) · [CI/CD](#-cicd) · [Configuration](#%EF%B8%8F-configuration) ·
[Status](#-project-status)

</div>

---

## Why Beacon?

Beacon combines the self-hosted, plugin-based model of [Hot Updater](https://hot-updater.dev)
with the release-management depth of [Stallion](https://stalliontech.io). You run the server,
you choose the database and the storage bucket, and nothing calls home.
See [`docs/feature-comparison.md`](./docs/feature-comparison.md) for a detailed comparison.

## ✨ Features

### Delivery
- **Binary-diff patches** — devices download a small delta against the bundle they already have
  (a one-line change ships as a few hundred bytes instead of a ~1 MB bundle), with a full-bundle fallback.
- **Ed25519-signed bundles** — every release is signed server-side and verified on the device
  before it is ever applied.
- **Install modes** — apply immediately (with a forced restart for mandatory updates) or stage
  silently for the next cold start.

### Release control
- **Channels** — e.g. `staging` and `production`, fully isolated, with zero-re-upload **promotion**
  of an already-signed release from one channel to another.
- **Gradual rollout** — deterministic per-device bucketing, plus a **scheduled rollout ramp**
  that climbs to a target percentage over time.
- **Canary allowlist** — ship a release to specific device IDs before opening it to anyone else.
- **Approval gates** — optionally require a second person to approve a release before it ships.
- **Scheduled releases** — activate a release automatically at a future time.

### Safety
- **Crash-aware auto-rollback** — a release whose crash rate crosses a per-app threshold is
  pulled automatically (and any in-progress ramp is cancelled).
- **Self-healing rollback** — rolling back re-ships the last known-good bundle as a new release,
  so devices that already installed the bad one recover on their next check.
- **Secret scanning** — uploads are scanned for leaked credentials (AWS keys, private keys, …)
  before they ship.
- **Audit log** and **webhook notifications** for rollbacks, approvals, and config changes.

### Visibility
- **Modern dashboard** (Next.js) for apps, channels, releases, devices, analytics, and team members.
- **Human-readable diffs** — GitHub-style line diffs between any two releases, per bundle module,
  and of the real source code (captured via `git diff` at deploy time).
- **GitHub integration** — link an app to a repo and see the real commit, author, and message
  behind each release.
- **QA Test Lab** — invite testers to preview an unreleased build inside the app with a ready-made
  in-app version-switcher modal, and collect pass/fail feedback.

### Self-hosting
- **Bring your own database** — PostgreSQL, MySQL, or SQLite, with identical schemas and test coverage.
- **Bring your own storage** — local filesystem for development, or any S3-compatible store
  (AWS S3, Cloudflare R2, MinIO, Supabase Storage).
- **Two-database design** — a fixed *System DB* (users, orgs, keys, encrypted credential vault)
  and a *Bundling DB* (apps, releases, devices) that can be connected and switched live from the dashboard.
- **CI/CD-ready** — narrowly scoped CI API keys for push-to-deploy pipelines.

## 🏗 Architecture

```
┌─────────────────┐   beacon deploy    ┌──────────────────────┐      ┌──────────────────┐
│  beacon CLI /   │ ─────────────────▶ │                      │ ───▶ │  Storage         │
│  CI pipeline    │                    │   Beacon server      │      │  local-fs / S3   │
└─────────────────┘                    │   (Hono API)         │      └──────────────────┘
┌─────────────────┐   dashboard API    │                      │      ┌──────────────────┐
│  Dashboard      │ ◀────────────────▶ │  diff · sign · gate  │ ───▶ │  System DB       │
│  (Next.js)      │                    │  rollout · rollback  │      │  Bundling DB     │
└─────────────────┘                    └──────────────────────┘      │  PG / MySQL / SQLite
                                                  ▲                  └──────────────────┘
                                 check-for-update │ report-status
                                                  ▼
                                       ┌──────────────────────┐
                                       │  Your React Native   │
                                       │  app + Beacon SDK    │
                                       └──────────────────────┘
```

**How a release moves**

1. **Deploy** — `beacon deploy` (or the dashboard) uploads a bundle. The server hashes it, diffs it
   against the channel's previous release, signs it with the app's Ed25519 key, and stores the full
   bundle plus the diff.
2. **Check** — the SDK calls `POST /check-for-update`. The server picks the newest release the device
   qualifies for (version range, rollout bucket, allowlist) and returns a diff or a full download,
   depending on what that device already has.
3. **Apply** — the SDK downloads, verifies the signature on-device, swaps the bundle in, and reports
   success or failure back.
4. **Protect** — if devices report crashes after applying, the server re-evaluates the release's crash
   rate and can roll it back automatically before the rest of the rollout sees it.

### Repository layout

| Package | Description |
|---|---|
| [`packages/shared`](./packages/shared) | Zod schemas and TypeScript types — the single source of truth for entities and API payloads |
| [`packages/core`](./packages/core) | Pure logic: delta diff/patch codec, rollout bucketing, Ed25519 signing, AES-256-GCM, auto-rollback |
| [`packages/db`](./packages/db) | Drizzle ORM schemas for Postgres, MySQL and SQLite, migrations, seed script |
| [`packages/providers`](./packages/providers) | Storage plugins — local filesystem and S3-compatible |
| [`packages/server`](./packages/server) | Hono API — dashboard API (JWT) and device API (API key) |
| [`packages/cli`](./packages/cli) | The `beacon` command-line tool |
| [`packages/sdk-react-native`](./packages/sdk-react-native) | React Native client SDK (JS + native Android/iOS modules) |
| [`apps/dashboard`](./apps/dashboard) | Next.js 15 + Tailwind v4 + shadcn/ui dashboard |
| [`examples/react-native-app`](./examples/react-native-app) | Minimal example app wired to the SDK |
| [`examples/ci-cd`](./examples/ci-cd) | Ready-to-use GitHub Actions deploy workflow |

The architecture contract every package is built against lives in [`SPEC.md`](./SPEC.md).

## 🚀 Quickstart

**Prerequisites:** Node.js ≥ 20, pnpm, and Docker (for local Postgres + MinIO).

```bash
# 1. Install dependencies
corepack enable            # or: npm install -g pnpm
pnpm install

# 2. Start Postgres + MinIO
pnpm docker:up

# 3. Configure the server (defaults work for local development)
cp .env.example .env

# 4. Run migrations and seed a demo org + app
pnpm db:migrate
pnpm --filter @beacon/db seed
#   → demo login: demo@beacon.dev / beacon-demo

# 5. Start the API server            → http://localhost:4000
pnpm --filter @beacon/server dev

# 6. Start the dashboard (new terminal) → http://localhost:3000
cd apps/dashboard
cp .env.local.example .env.local
pnpm dev
```

Then ship your first release with the CLI:

```bash
pnpm --filter @beacon/cli exec tsx src/index.ts login
pnpm --filter @beacon/cli exec tsx src/index.ts deploy \
  --app demo-app --channel production --bundle ./my-bundle.js
```

> **Tip:** On a fresh install you can sign up and log in before any Bundling DB is connected —
> connect one later from **Settings → Database**.

## 📱 React Native SDK

```tsx
import { BeaconUpdater, BeaconUpdaterProvider, useBeaconUpdate } from '@beacon/sdk-react-native';

BeaconUpdater.configure({
  apiUrl: 'https://ota.example.com/api/v1',
  apiKey: '<device API key>',
  appId: '<app uuid>',
  channel: 'production',
  publicKeyPem: '<Ed25519 public key from `beacon keygen`>',
});

export default function App() {
  return (
    <BeaconUpdaterProvider>
      <UpdateBanner />
      <RestOfApp />
    </BeaconUpdaterProvider>
  );
}

function UpdateBanner() {
  const { status, progress, isRestartRequired, restartNow } = useBeaconUpdate();
  if (isRestartRequired) return <Banner onPress={restartNow}>Update ready — tap to restart</Banner>;
  if (status === 'downloading' && progress) return <Banner>Downloading… {Math.round(progress.fraction * 100)}%</Banner>;
  return null;
}
```

By default the provider checks for updates on launch and whenever the app returns to the foreground,
downloads automatically, applies mandatory updates immediately, and stages the rest for the next restart.
An imperative API (`checkForUpdate`, `downloadUpdate`, `applyUpdate`, `restartApp`) is also available.

Full install steps, native setup, and the API reference are in the
[SDK README](./packages/sdk-react-native/README.md).

## ⌨️ CLI

| Command | What it does |
|---|---|
| `beacon login` | Authenticate against your Beacon server |
| `beacon apps` / `beacon channels` | Manage apps and channels |
| `beacon apps api-keys create\|list\|revoke` | Manage device and CI API keys |
| `beacon keygen` | Generate an Ed25519 signing keypair |
| `beacon deploy` | Upload, diff, sign, and publish a bundle |
| `beacon rollout` / `beacon rollback` | Adjust rollout percentage or roll a release back |
| `beacon releases promote` | Copy a signed release to another channel, no re-upload |
| `beacon releases allowlist add\|list\|remove` | Manage canary devices for a release |
| `beacon releases diff\|files\|source` | Inspect what changed between releases |
| `beacon db connect\|list\|activate\|schema\|migrations` | Manage the Bundling DB |
| `beacon setup connect` | Connect a Bundling DB non-interactively (Docker / CI) |

## 🔁 CI/CD

Create a CI-scoped key (**Settings → API keys**, scope *CI/CD*), store it as the `BEACON_API_TOKEN`
secret, and deploy on every merge:

```bash
BEACON_API_TOKEN=*** BEACON_API_URL=https://beacon.example.com/api/v1 \
  beacon deploy --channel-id <channel-uuid> --bundle ./build/index.android.bundle --rollout 100
```

CI keys can only create releases — they can't approve, promote, or change rollouts, so a leaked
pipeline secret can't bypass approval gates. Each CI release is labelled in the audit log and dashboard.
A complete GitHub Actions workflow is in [`examples/ci-cd`](./examples/ci-cd).

## ⚙️ Configuration

All server settings live in [`.env.example`](./.env.example). The key ones:

| Variable | Purpose |
|---|---|
| `JWT_SECRET`, `BEACON_MASTER_KEY` | Auth signing and credential encryption — generate with `openssl rand -hex 32` |
| `BEACON_DB_DRIVER`, `DATABASE_URL` | System DB: `postgres`, `mysql`, or `sqlite` (`BEACON_SQLITE_PATH`) |
| `BEACON_BUNDLING_DB_DRIVER`, `BEACON_BUNDLING_DATABASE_URL` | Optional separate Bundling DB (defaults to the System DB) |
| `BEACON_STORAGE_DRIVER` | `local-fs` (dev) or `s3` (see `BEACON_S3_*`) |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | Optional GitHub OAuth App integration |

Check a database connection before migrating:

```bash
pnpm --filter @beacon/db run test-connection
```

## 🧪 Development

```bash
pnpm typecheck   # typecheck every package
pnpm test        # unit tests + integration suite
```

The server's integration suite (44 tests covering releases, promotion, rollback, allowlists, approvals,
secret scanning, scheduling, CI keys, and QA previews) runs against real PostgreSQL, MySQL, and SQLite
databases. iOS native builds are verified in CI via
[`verify-ios-sdk.yml`](./.github/workflows/verify-ios-sdk.yml).

## 📍 Project status

Beacon is under active development (`v0.1.0`). The full release loop — deploy, diff, sign, download,
verify, apply, and roll back — has been verified end to end on Android emulators and a physical Android
device. For the detailed verification history, see the
[previous README](https://github.com/MAVUNDL/beacon-ota/blob/c14964c870493e4189e479348ae4b767cb016373/README.md)
and the [SDK README](./packages/sdk-react-native/README.md).

**Known limitations**
- **iOS** builds in CI but hasn't yet been run on a real simulator or device; Brotli decompression
  isn't wired up on iOS yet.
- Some server routes (`auth`, `apps`, `orgs`, `qaSessions`) don't have automated integration tests yet.
- Beacon is **self-hosted only** — there is no managed cloud offering, by design.

## 🤝 Contributing

Contributions are welcome — see [`CONTRIBUTING.md`](./CONTRIBUTING.md).

## 📄 License

[MIT](./LICENSE)
