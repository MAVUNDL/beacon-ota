# CI/CD deploys

Beacon's CI/CD story is deliberately just the `beacon` CLI plus one environment variable — there's
no separate "CI mode," no vendor-specific integration to install, and no webhook Beacon needs to
receive from your git host. Any CI/CD platform that can run a Node CLI and set an env var works:
GitHub Actions, GitLab CI, Bitrise, CircleCI, Jenkins, Codemagic, Appcircle, an Expo EAS Build
hook, or a bare cron job on a self-hosted runner. [`github-actions-deploy.yml`](./github-actions-deploy.yml)
in this directory is a real, runnable GitHub Actions example — the same three ingredients
(`BEACON_API_TOKEN` env var, `beacon deploy --channel-id ...`, a CI-scoped key) are exactly what
you'd wire into any of the others. Only the GitHub Actions example has actually been run in this
project (see the root README's "Verified live" narrative for Phase 3); the other platforms are an
architectural claim, not a per-platform verification — nothing about Beacon's CLI is
GitHub-specific, but it hasn't been separately tested against Bitrise/CircleCI/etc. in this repo.

## Push-to-deploy, not developer-runs-the-CLI

This is deploy triggered by merging/pushing code — a pipeline runs `beacon deploy` on the
engineer's behalf after their PR lands, the same way it would run any other build step. That's a
different flow from an engineer running `beacon deploy` themselves from their own machine (which
also still works, unchanged, and uses their own real login session, not a CI key) — the two are
independent ways to ship a release, not alternatives to choose between once and lock in.

## Why a CI key can't do everything a real login can

A `scope: "ci"` API key (`beacon apps api-keys create --scope ci`, or the dashboard's
Settings → API keys) is intentionally narrower than a real dashboard session:

| | A real session (`beacon login`) | A CI key (`scope: "ci"`) |
|---|---|---|
| Create a release (`POST /channels/:id/releases`) | ✅ | ✅ |
| List apps/channels by slug (`beacon deploy --app x --channel y`) | ✅ | ❌ — use `--channel-id <uuid>`, looked up once during setup |
| Approve / reject / promote / adjust rollout (`/releases/:id/...`) | ✅ | ❌ |

That last row is the important one, not an oversight: `POST /releases/:id/approve` refuses to let
a release's own creator approve it (`createdByUserId === session.userId`). A CI-created release
has `createdByUserId: null` — no session ever created it — so if CI keys could reach that route at
all, that self-approval guard would never match and CI would be able to approve *any* pending
release, including its own. Scoping CI keys to `/channels/*` only (deploy) and away from
`/releases/*` (approve/reject/promote/ramp) and `/apps/*` (list) keeps the actual security
property intact: **CI ships a release exactly the way its channel is configured — immediately
live, or `pending_approval` waiting on a human — and cannot make a release go further than that
config already allows.** A leaked `BEACON_API_TOKEN` from a CI secret lets someone push a new
release; it does not let them approve one, reject one, promote one to another channel, or ramp
one's rollout — that still needs a real logged-in person.

Every release created this way is also visibly marked in the audit log —
`metadata: { deployedVia: "ci", ciKeyName: "<key name>" }` — so "who/what shipped this" stays
answerable even when no human session was involved.

## Attribution note

`releases.createdByUserId` and the audit log's `actorUserId` are genuinely `null` for a
CI-created release (there's no dashboard session to attribute it to) — this is correct, not a
missing-data bug. `commitSha` and `description` are unaffected: `beacon deploy` still captures the
real git commit it ran against and defaults `description` to that commit's own subject line,
regardless of whether it's a human or a pipeline invoking the command.
