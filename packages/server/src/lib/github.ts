import { env } from "../env.js";

/**
 * The server-side half of Beacon's GitHub OAuth App integration (Settings > Integrations >
 * GitHub). Deliberately a real OAuth App, not a pasted personal access token — an operator clicks
 * "Connect with GitHub", authorizes on github.com, and the resulting user-to-server access token
 * is what every function here uses. `GITHUB_CLIENT_ID`/`GITHUB_CLIENT_SECRET` (see env.ts) are the
 * only Beacon-side config; both unset just means the integration doesn't appear as connectable.
 *
 * The access token itself lives encrypted in the System DB's generic credential vault (`kind:
 * "github"` — see `enums.ts`), the exact same table and encryption scheme the database credential
 * vault already uses (`packages/server/src/lib/masterKey.ts`).
 */

export function isGitHubConfigured(): boolean {
  return Boolean(env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET);
}

/** Where GitHub redirects the browser back to after an operator authorizes — must exactly match
 *  what's registered on the GitHub OAuth App itself (github.com's side rejects a mismatch). */
export function githubCallbackUrl(): string {
  return `${env.BEACON_DASHBOARD_URL.replace(/\/$/, "")}/settings/integrations/github/callback`;
}

/** The URL to send the browser to start the OAuth handshake. `state` is a short-lived, signed
 *  token (not a raw random string kept in server memory — see `routes/integrations.ts`) that both
 *  guards against CSRF and carries which org/user is connecting, since this server is otherwise
 *  stateless between requests. `repo` scope is the minimum GitHub scope that can read commit data
 *  from private repos; public-only repos would need no scope at all, but most self-hosted OTA
 *  users' app repos are private. */
export function buildAuthorizeUrl(state: string): string {
  const params = new URLSearchParams({
    client_id: env.GITHUB_CLIENT_ID!,
    redirect_uri: githubCallbackUrl(),
    scope: "repo",
    state,
  });
  return `https://github.com/login/oauth/authorize?${params.toString()}`;
}

export interface GitHubIdentity {
  accessToken: string;
  login: string;
  avatarUrl: string;
}

/** Exchanges the one-time `code` GitHub's redirect carried for a real access token, then fetches
 *  just enough profile info (`login`, avatar) to name the saved credential something recognizable
 *  ("GitHub — octocat") rather than an opaque id. Throws on any failure — the caller (the OAuth
 *  callback route) treats that as the whole connection attempt failing, which is the correct
 *  behavior: there's no partial-success state worth persisting here. */
export async function exchangeCodeForToken(code: string): Promise<GitHubIdentity> {
  const tokenRes = await fetch("https://github.com/login/oauth/access_token", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({
      client_id: env.GITHUB_CLIENT_ID,
      client_secret: env.GITHUB_CLIENT_SECRET,
      code,
      redirect_uri: githubCallbackUrl(),
    }),
  });
  if (!tokenRes.ok) throw new Error(`GitHub token exchange failed (${tokenRes.status})`);
  const tokenBody = (await tokenRes.json()) as { access_token?: string; error?: string; error_description?: string };
  if (!tokenBody.access_token) throw new Error(tokenBody.error_description ?? tokenBody.error ?? "GitHub did not return an access token");

  const accessToken = tokenBody.access_token;
  const user = await githubApiRequest<{ login: string; avatar_url: string }>(accessToken, "/user");
  return { accessToken, login: user.login, avatarUrl: user.avatar_url };
}

/** Thin wrapper over GitHub's REST API — every call site here needs the same auth header and the
 *  same "non-2xx means throw with GitHub's own message" handling, so it isn't repeated per call. */
async function githubApiRequest<T>(accessToken: string, path: string, init?: { method?: "POST"; body?: unknown }): Promise<T> {
  const res = await fetch(`https://api.github.com${path}`, {
    method: init?.method,
    headers: {
      authorization: `Bearer ${accessToken}`,
      accept: "application/vnd.github+json",
      "x-github-api-version": "2022-11-28",
      ...(init?.body ? { "content-type": "application/json" } : {}),
    },
    body: init?.body ? JSON.stringify(init.body) : undefined,
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => undefined)) as { message?: string } | undefined;
    throw new Error(body?.message ?? `GitHub API request failed (${res.status})`);
  }
  return res.json() as Promise<T>;
}

export type TestGitHubTokenResult = { ok: true; login: string } | { ok: false; reason: string };

/** Confirms a stored access token still works — GitHub tokens can be revoked from the user's own
 *  GitHub settings at any time, independent of anything Beacon does. */
export async function testGitHubToken(accessToken: string): Promise<TestGitHubTokenResult> {
  try {
    const user = await githubApiRequest<{ login: string }>(accessToken, "/user");
    return { ok: true, login: user.login };
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) };
  }
}

export interface GitHubRepoSummary {
  owner: string;
  name: string;
  fullName: string;
  private: boolean;
}

/** Repos the connected account can access, for the "link a repo to this app" picker — paginated
 *  100-at-a-time (GitHub's max per page), capped at 500 total so one account with thousands of
 *  repos can't turn this into an unbounded fetch loop; the picker has a search box for anyone past
 *  that, same tradeoff a real GitHub org's own repo switcher makes. */
export async function listAccessibleRepos(accessToken: string): Promise<GitHubRepoSummary[]> {
  const repos: GitHubRepoSummary[] = [];
  for (let page = 1; page <= 5; page++) {
    const batch = await githubApiRequest<{ owner: { login: string }; name: string; full_name: string; private: boolean }[]>(
      accessToken,
      `/user/repos?per_page=100&page=${page}&sort=pushed`,
    );
    repos.push(...batch.map((r) => ({ owner: r.owner.login, name: r.name, fullName: r.full_name, private: r.private })));
    if (batch.length < 100) break;
  }
  return repos;
}

export interface GitHubCommitDetail {
  sha: string;
  message: string;
  htmlUrl: string;
  authorName: string;
  authorAvatarUrl: string | null;
  authorLogin: string | null;
  committedAt: string;
}

/** Real commit detail for a release's `commitSha` — the enrichment a hosted-git-provider
 *  integration adds on top of the local `git diff` `beacon deploy` already captures at deploy
 *  time (see `sourceDiff.ts`): who authored it (with their real GitHub identity, not just
 *  whatever name/email their local git config happened to have), and a real link back to the
 *  commit on GitHub. */
export async function fetchCommit(accessToken: string, owner: string, repo: string, sha: string): Promise<GitHubCommitDetail> {
  const commit = await githubApiRequest<{
    sha: string;
    html_url: string;
    commit: { message: string; author: { name: string; date: string } };
    author: { login: string; avatar_url: string } | null;
  }>(accessToken, `/repos/${owner}/${repo}/commits/${sha}`);
  return {
    sha: commit.sha,
    message: commit.commit.message,
    htmlUrl: commit.html_url,
    authorName: commit.commit.author.name,
    authorAvatarUrl: commit.author?.avatar_url ?? null,
    authorLogin: commit.author?.login ?? null,
    committedAt: commit.commit.author.date,
  };
}

export type CommitStatusState = "pending" | "success" | "failure" | "error";

/**
 * Posts a commit status to GitHub — the same mechanism any real CI system uses to show up as a
 * check on a commit/PR ("beacon/deploy — Deployed to production"), so a release triggered by a
 * CI/CD pipeline (see `requireSessionOrCiKey` in ../auth.ts) is visible right where the engineer
 * who merged the change actually looks, not just in Beacon's own dashboard. Best-effort by design
 * at every call site — a status-post failure must never fail (or even slow down the visible result
 * of) the deploy itself, the same "never load-bearing" posture `notifyRollback`'s webhook and
 * `fetchCommit`'s enrichment already take.
 */
export async function postCommitStatus(
  accessToken: string,
  owner: string,
  repo: string,
  sha: string,
  status: { state: CommitStatusState; description: string; targetUrl?: string },
): Promise<void> {
  await githubApiRequest(accessToken, `/repos/${owner}/${repo}/statuses/${sha}`, {
    method: "POST",
    body: {
      state: status.state,
      description: status.description.slice(0, 140), // GitHub's own hard limit on this field
      context: "beacon/deploy",
      ...(status.targetUrl ? { target_url: status.targetUrl } : {}),
    },
  });
}
