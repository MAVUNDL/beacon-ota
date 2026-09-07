# Contributing to Beacon

## Monorepo layout

See [SPEC.md](./SPEC.md) for the full architecture and cross-package contract — read it before
changing any shared type, DB column, or API route, since `cli`, `dashboard`, and
`sdk-react-native` are all written against it.

## Setup

```bash
corepack enable    # or: npm install -g pnpm
pnpm install
pnpm docker:up      # Postgres + MinIO for local dev
pnpm db:migrate
pnpm db:seed
cp .env.example .env
pnpm --filter @beacon/server dev
```

## Workflow

- `packages/shared` is the source of truth for types — never redeclare an entity shape in
  another package; import it.
- Every package should typecheck clean: `pnpm --filter <name> exec tsc --noEmit`.
- `packages/core` has unit tests for anything non-trivial (the delta codec, rollout bucketing,
  auto-rollback threshold logic) — run `pnpm --filter @beacon/core test`. Add tests alongside
  any change to that package.
- Keep `docs/feature-comparison.md` honest — if you add or drop a feature, update it.

## Branching / commits

Branch from `main`, keep commits scoped to one logical change, and open a PR describing what
changed and why.
