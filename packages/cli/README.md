# @beacon/cli

`beacon` — the command-line client for [Beacon](../../SPEC.md), a self-hosted OTA update
platform for React Native. It talks to the dashboard API exposed by `packages/server` at
`/api/v1` (base URL configurable, default `http://localhost:4000/api/v1`).

## Install / development

From the monorepo root:

```sh
pnpm install
pnpm --filter @beacon/cli dev -- --help   # runs src/index.ts directly via tsx
```

To build the real `bin`:

```sh
pnpm --filter @beacon/cli build           # tsc -> dist/index.js
node packages/cli/dist/index.js --help
```

## Config layering

Three sources of config are merged, in this priority order:

1. **CLI flags** (e.g. `--app`, `--channel`, `--api-url`) — highest priority.
2. **`.beaconrc.json`** in the current working directory — `{ appSlug, defaultChannel }`,
   written by `beacon init`. Lets `deploy`/`rollout`/`rollback`/`releases list` omit
   `--app`/`--channel` when run from inside a project.
3. **`~/.beacon/config.json`** — `{ apiUrl, token }`, written by `beacon login` (file mode
   `0600`). Holds your session and the dashboard API base URL.

If a value isn't found in any layer, a hardcoded default is used where one exists (the API
base URL defaults to `http://localhost:4000/api/v1`).

## Commands

- `beacon login` — prompts for API URL / email / password, signs in via `POST /auth/login`,
  and stores the session.
- `beacon logout` — clears `~/.beacon/config.json`.
- `beacon whoami` — `GET /auth/me`.
- `beacon apps create --name --slug --platform <ios|android|both> --bundle-id` /
  `beacon apps list` — `POST`/`GET /apps`.
- `beacon channel create --app <slug> --name <name>` /
  `beacon channel list --app <slug>` — `POST`/`GET /apps/:appId/channels`.
- `beacon deploy --app <slug> --channel <name> --bundle <path> [--target-version <range>]
  [--rollout <0-100>] [--mandatory] [--description <text>]` — uploads a bundle as
  `multipart/form-data` to `POST /channels/:channelId/releases` and prints the resulting
  release (label, bundle size, diff size + % saved if a diff was generated, whether it's
  signed).
- `beacon rollout set --release <releaseId> --percentage <0-100>` — `PATCH /releases/:id`.
- `beacon rollback --release <releaseId>` (or `--app <slug> --channel <name>`, which resolves
  the channel's current top active release first) — `POST /releases/:id/rollback`.
- `beacon releases list --app <slug> --channel <name>` — `GET /channels/:channelId/releases`.
- `beacon keygen [--out <dir>]` — generates a **standalone** Ed25519 keypair locally via
  `@beacon/core`'s `generateSigningKeyPair()`, for inspection/backup only. **This is not how
  app signing keys normally get created** — `beacon apps create` already generates and stores
  a signing keypair server-side for every app, and that private key never leaves the server.
- `beacon init [--app <slug>] [--channel <name>]` — interactively scaffolds `.beaconrc.json`
  in the current directory.

Run `beacon <command> --help` for the full flag list of any command.

## Notes / deviations from the task brief

- `login`/`whoami`/every resource command also accept a per-invocation `--api-url` flag that
  overrides the stored config for just that call (useful for scripting against a second
  environment without a full re-login).
- `deploy`'s `--rollout` accepts `0-100` and is validated client-side before the upload, since
  a bad value would otherwise only surface after the (potentially large) bundle upload
  completes.
- App/channel resolution (`slug` -> id, `name` -> id) is done client-side by listing
  `GET /apps` / `GET /apps/:appId/channels` and matching, exactly as the task spec describes;
  there's no dedicated "get by slug" endpoint on the server.
