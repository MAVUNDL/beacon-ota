<div align="center">

<img src="./docs/assets/beacon-hero.svg" alt="Beacon — self-hosted over-the-air updates for React Native" width="100%">

<br>

<a href="./LICENSE"><img src="https://img.shields.io/badge/license-MIT-a78bfa?style=for-the-badge" alt="MIT license"></a>
<img src="https://img.shields.io/badge/version-0.1.0-22d3ee?style=for-the-badge" alt="Version 0.1.0">
<img src="https://img.shields.io/badge/node-%E2%89%A520-339933?style=for-the-badge&logo=node.js&logoColor=white" alt="Node 20+">
<img src="https://img.shields.io/badge/TypeScript-5-3178C6?style=for-the-badge&logo=typescript&logoColor=white" alt="TypeScript">
<img src="https://img.shields.io/badge/React_Native-SDK-61DAFB?style=for-the-badge&logo=react&logoColor=black" alt="React Native SDK">

<h3>
  <a href="#-features">Features</a>
  <span> · </span>
  <a href="#-how-it-works">How it works</a>
  <span> · </span>
  <a href="#-quickstart">Quickstart</a>
  <span> · </span>
  <a href="#-react-native-sdk">SDK</a>
  <span> · </span>
  <a href="#-cli">CLI</a>
  <span> · </span>
  <a href="#-cicd">CI/CD</a>
</h3>

</div>

<br>

> **Beacon** lets you push JavaScript updates to your React Native app without waiting on the app stores —
> from infrastructure **you** own. It pairs the self-hosted, plugin-based model of
> [Hot Updater](https://hot-updater.dev) with the release-management depth of
> [Stallion](https://stalliontech.io): binary-diff patches, gradual rollouts, signed bundles,
> crash-aware rollback, and a modern dashboard. Nothing calls home.

<table>
  <tr>
    <td align="center" width="25%">
      <h3>489 B</h3>
      <sub>real binary diff shipped<br>for a ~1 MB bundle change</sub>
</td>
    <td align="center" width="25%">
      <h3>Ed25519</h3>
      <sub>every bundle signed on the server,<br>verified on the device</sub>
</td>
    <td align="center" width="25%">
      <h3>3 databases</h3>
      <sub>Postgres, MySQL or SQLite —<br>same schema, same tests</sub>
</td>
    <td align="center" width="25%">
      <h3>0 lock-in</h3>
      <sub>self-hosted, MIT-licensed,<br>bring your own storage</sub>
</td>
  </tr>
</table>

## ✨ Features

<table>
  <tr>
<td valign="top" width="50%">

#### 📦 Delivery
- **Binary-diff patches** — devices fetch only the bytes that changed, with full-bundle fallback
- **Signed bundles** — Ed25519 signature checked on-device before anything is applied
- **Install modes** — apply now (forced restart for mandatory updates) or on next launch

#### 🎯 Release control
- **Channels** — isolated `staging` / `production`, with zero-re-upload **promotion**
- **Gradual rollouts** — deterministic device bucketing and **scheduled ramps**
- **Canary allowlist** — ship to specific devices before anyone else
- **Approval gates** and **scheduled releases**

</td>
<td valign="top" width="50%">

#### 🛡 Safety
- **Crash-aware auto-rollback** — per-app crash-rate thresholds
- **Self-healing rollback** — devices on a bad release recover automatically
- **Secret scanning** — blocks bundles that leak keys or credentials
- **Audit log** and **webhooks** for every critical action

#### 🔭 Visibility
- **Dashboard** for apps, releases, devices, analytics and teams
- **GitHub-style diffs** — bundle, per-module, and real source code
- **GitHub integration** — the commit and author behind every release
- **QA Test Lab** — in-app version switcher for testers

</td>
  </tr>
</table>

## 🧭 How it works

<div align="center">
  <img src="./docs/assets/beacon-flow.svg" alt="Release flow: the CLI deploys a bundle to the Beacon server, which stores it, records a signed release, and serves a small signed diff to devices that check for updates" width="100%">
</div>

<br>

| Step | What happens |
|:---:|---|
| **1 · Deploy** | `beacon deploy` uploads a bundle. The server hashes it, diffs it against the channel's previous release, and signs it with the app's Ed25519 key. |
| **2 · Store** | The full bundle and the diff go to storage; the signed release is recorded in the database. |
| **3 · Check** | The SDK calls `check-for-update`. The server picks the newest release this device qualifies for — by version range, rollout bucket and allowlist. |
| **4 · Apply** | The device downloads a diff (or full bundle), verifies the signature, swaps it in, and reports back. Crash spikes trigger an automatic rollback. |

## 🚀 Quickstart

> **Prerequisites:** Node.js 20+, pnpm and Docker.

```bash
# Install dependencies
corepack enable && pnpm install

# Start Postgres + MinIO, then configure the server (defaults work locally)
pnpm docker:up
cp .env.example .env

# Create the schema and a demo org/app  →  login: demo@beacon.dev / beacon-demo
pnpm db:migrate
pnpm --filter @beacon/db seed

# Run the API (http://localhost:4000)
pnpm --filter @beacon/server dev
```

In a second terminal, start the dashboard at **http://localhost:3000**:

```bash
cd apps/dashboard && cp .env.local.example .env.local && pnpm dev
```

Ship your first release:

```bash
pnpm --filter @beacon/cli exec tsx src/index.ts login
pnpm --filter @beacon/cli exec tsx src/index.ts deploy --app demo-app --channel production --bundle ./my-bundle.js
```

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

The provider checks for updates on launch and whenever the app returns to the foreground, applies
mandatory updates immediately, and stages the rest for the next restart. Prefer full control? Use the
imperative API: `checkForUpdate`, `downloadUpdate`, `applyUpdate`, `restartApp`.
→ [SDK documentation](./packages/sdk-react-native/README.md)

## 🧰 CLI

<details>
<summary><b>Command reference</b></summary>

<br>

| Command | What it does |
|---|---|
| `beacon login` | Authenticate against your Beacon server |
| `beacon apps` · `beacon channels` | Manage apps and channels |
| `beacon apps api-keys create\|list\|revoke` | Manage device and CI API keys |
| `beacon keygen` | Generate an Ed25519 signing keypair |
| `beacon deploy` | Upload, diff, sign and publish a bundle |
| `beacon rollout` · `beacon rollback` | Change rollout percentage or roll a release back |
| `beacon releases promote` | Copy a signed release to another channel — no re-upload |
| `beacon releases allowlist add\|list\|remove` | Manage canary devices |
| `beacon releases diff\|files\|source` | See exactly what changed between releases |
| `beacon db connect\|list\|activate\|schema\|migrations` | Manage the Bundling DB |
| `beacon setup connect` | Connect a Bundling DB non-interactively (Docker / CI) |

</details>

## 🔁 CI/CD

Create a **CI-scoped** API key (*Settings → API keys*), save it as the `BEACON_API_TOKEN` secret, and
deploy on every merge:

```bash
beacon deploy --channel-id <channel-uuid> --bundle ./build/index.android.bundle --rollout 100
```

CI keys can **only create releases** — they can't approve, promote or change rollouts, so a leaked
pipeline secret can't bypass your approval gates. Every CI release is labelled in the audit log.
A ready-to-use GitHub Actions workflow lives in [`examples/ci-cd`](./examples/ci-cd).

## 🔧 Configuration

<details>
<summary><b>Environment variables</b> — full list in <a href="./.env.example"><code>.env.example</code></a></summary>

<br>

| Variable | Purpose |
|---|---|
| `JWT_SECRET`, `BEACON_MASTER_KEY` | Auth signing and credential encryption — use `openssl rand -hex 32` |
| `BEACON_DB_DRIVER`, `DATABASE_URL` | System DB: `postgres`, `mysql` or `sqlite` (`BEACON_SQLITE_PATH`) |
| `BEACON_BUNDLING_DB_DRIVER`, `BEACON_BUNDLING_DATABASE_URL` | Optional separate Bundling DB (defaults to the System DB) |
| `BEACON_STORAGE_DRIVER` | `local-fs` for development, `s3` for AWS S3 / R2 / MinIO (`BEACON_S3_*`) |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | Optional GitHub OAuth App integration |

Verify a database connection before migrating: `pnpm --filter @beacon/db run test-connection`

</details>

## 🧱 Architecture

<details>
<summary><b>Monorepo layout</b></summary>

<br>

| Package | Description |
|---|---|
| [`packages/shared`](./packages/shared) | Zod schemas and types — the single source of truth for every payload |
| [`packages/core`](./packages/core) | Delta codec, rollout bucketing, Ed25519 signing, AES-256-GCM, auto-rollback |
| [`packages/db`](./packages/db) | Drizzle schemas for Postgres, MySQL and SQLite, migrations, seed |
| [`packages/providers`](./packages/providers) | Storage plugins — local filesystem and S3-compatible |
| [`packages/server`](./packages/server) | Hono API — dashboard API (JWT) and device API (API key) |
| [`packages/cli`](./packages/cli) | The `beacon` command-line tool |
| [`packages/sdk-react-native`](./packages/sdk-react-native) | React Native SDK — JS plus native Android and iOS modules |
| [`apps/dashboard`](./apps/dashboard) | Next.js 15, Tailwind v4 and shadcn/ui dashboard |
| [`examples/`](./examples) | Example React Native app and CI/CD workflow |

Beacon uses two databases: a fixed **System DB** (users, orgs, API keys, encrypted credential vault)
and a **Bundling DB** (apps, releases, devices) that can be connected and switched live from the dashboard.
The full contract is in [`SPEC.md`](./SPEC.md); the competitive comparison is in
[`docs/feature-comparison.md`](./docs/feature-comparison.md).

</details>

<div align="center">

**Built with**

<img src="https://img.shields.io/badge/Hono-E36002?style=flat-square&logo=hono&logoColor=white" alt="Hono">
<img src="https://img.shields.io/badge/Next.js_15-000000?style=flat-square&logo=next.js&logoColor=white" alt="Next.js">
<img src="https://img.shields.io/badge/Tailwind_v4-06B6D4?style=flat-square&logo=tailwindcss&logoColor=white" alt="Tailwind CSS">
<img src="https://img.shields.io/badge/Drizzle-C5F74F?style=flat-square&logo=drizzle&logoColor=black" alt="Drizzle ORM">
<img src="https://img.shields.io/badge/PostgreSQL-4169E1?style=flat-square&logo=postgresql&logoColor=white" alt="PostgreSQL">
<img src="https://img.shields.io/badge/MySQL-4479A1?style=flat-square&logo=mysql&logoColor=white" alt="MySQL">
<img src="https://img.shields.io/badge/SQLite-003B57?style=flat-square&logo=sqlite&logoColor=white" alt="SQLite">
<img src="https://img.shields.io/badge/Turborepo-EF4444?style=flat-square&logo=turborepo&logoColor=white" alt="Turborepo">
<img src="https://img.shields.io/badge/pnpm-F69220?style=flat-square&logo=pnpm&logoColor=white" alt="pnpm">

</div>

## 🧪 Development

```bash
pnpm typecheck   # typecheck every package
pnpm test        # unit tests + integration suite
```

The server's 44-test integration suite runs against real **PostgreSQL**, **MySQL** and **SQLite**
databases, and iOS native builds are verified in CI by
[`verify-ios-sdk.yml`](./.github/workflows/verify-ios-sdk.yml).

## 📍 Project status

Beacon is in active development (**v0.1.0**). The full release loop — deploy, diff, sign, download,
verify, apply and roll back — has been verified end to end on Android emulators and a physical Android device.

- **iOS** builds in CI but hasn't yet been run on a simulator or device; Brotli decompression isn't wired up on iOS yet.
- Some server routes (`auth`, `apps`, `orgs`, `qaSessions`) still need automated integration tests.
- Beacon is **self-hosted only** — there's no managed cloud offering, by design.

The detailed verification history lives in the
[previous README](https://github.com/MAVUNDL/beacon-ota/blob/c14964c870493e4189e479348ae4b767cb016373/README.md)
and the [SDK README](./packages/sdk-react-native/README.md).

## 🤝 Contributing

Contributions are welcome — read [`CONTRIBUTING.md`](./CONTRIBUTING.md) to get started.

## 📄 License

Released under the [MIT License](./LICENSE).

<br>

<div align="center">
  <img src="./docs/assets/beacon-footer.svg" alt="Ship fast. Roll back faster." width="100%">
</div>
