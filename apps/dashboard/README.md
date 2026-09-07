# @beacon/dashboard

The Beacon web dashboard — Next.js 15 (App Router) + Tailwind CSS v4 + shadcn/ui.

## Stack

- **Next.js 15** (App Router, TypeScript, React 19)
- **Tailwind CSS v4** with a CSS-variable design token system (light/dark, shadcn convention)
- **shadcn/ui** primitives under `components/ui/` (button, card, dialog, table, badge, slider,
  tabs, dropdown-menu, select, switch, sonner, avatar, input, label, form, skeleton, separator,
  progress, textarea, command)
- **@tanstack/react-table** for the release data table
- **recharts** for the adoption/event-breakdown charts
- **cmdk** for the Cmd-K command palette
- **sonner** for toasts
- **next-themes** for dark/light (dark by default)
- **react-hook-form + zod** for form validation

## Getting started

From the monorepo root:

```bash
pnpm install
pnpm --filter @beacon/dashboard dev
```

The dashboard expects the Beacon server at `NEXT_PUBLIC_BEACON_API_URL` (defaults to
`http://localhost:4000/api/v1`). Create `apps/dashboard/.env.local` to override it:

```
NEXT_PUBLIC_BEACON_API_URL=http://localhost:4000/api/v1
```

## Auth storage tradeoff

The dashboard stores its JWT in `localStorage` (see `lib/auth-context.tsx`) rather than an
httpOnly cookie. That's simpler for a client that talks directly to the Hono API over `fetch`
from any origin, at the cost of the token being readable by any script on the page. Acceptable
for a self-hosted internal tool; revisit if the dashboard ever embeds third-party scripts.

## Structure

```
app/
  (auth)/login, (auth)/signup        — unauthenticated pages
  (dashboard)/                       — sidebar + topbar chrome, requires a session
    page.tsx                         — org dashboard (apps grid)
    apps/[appId]/                    — app overview, devices, analytics
    apps/[appId]/channels/[channelId]/            — release table
    apps/[appId]/channels/[channelId]/releases/[releaseId]/  — release detail, QA lab
    settings/team, settings/api-keys
components/
  ui/            — shadcn primitives
  charts/        — recharts wrappers
  *.tsx          — app-level composed components (sidebar, topbar, dialogs, tables)
lib/
  api.ts                — typed fetch client (imports types from @beacon/shared)
  auth-context.tsx       — localStorage-backed auth context
  breadcrumb-context.tsx — lets pages set the topbar's breadcrumb trail
  use-api-query.ts       — small GET-request hook (loading/error/refetch)
  use-debounced-callback.ts
  utils.ts               — cn() + formatting helpers
```

## Known deviations from the task spec

- The command palette jumps to apps and their Devices/Analytics pages, plus static
  navigation — it does not eagerly index every channel/release across every app, since that
  would mean an unbounded number of requests on every keystroke for orgs with many apps.
  Channel/release navigation happens from the app/channel pages themselves.
- `DELETE /api-keys/:id` in the task prompt is described as its own path, but the actual server
  route (`packages/server/src/routes/apps.ts`) registers it as `DELETE /apps/api-keys/:keyId`
  (mounted under the `/apps` router) and `GET/POST /apps/:appId/api-keys` ignore `:appId`
  entirely, scoping only by org. `lib/api.ts` and the API keys settings page match that actual
  behavior (using any existing app's id as the path placeholder) rather than the prompt's
  described shape.
- `/apps/[appId]/analytics` has no dedicated backend rollup route, so it aggregates
  client-side from each channel's latest release + that release's `/analytics` endpoint, as
  suggested by the task description.
