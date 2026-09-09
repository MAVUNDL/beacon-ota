import { bundlingDb, eq, rolloutRules } from "@beacon/db";

/**
 * Completes a feature that was only ever half-built: `rollout_rules` (`packages/db/src/
 * schema.ts`) declares "allowlist"/"custom_key" rule types alongside "percentage", but nothing in
 * the server ever read or wrote the table — `check-for-update` only ever consulted the flat
 * `releases.rolloutPercentage` column (`@beacon/core`'s `assignRollout`). This file is the missing
 * read/write layer for the "allowlist" case specifically: canary/QA device targeting, layered on
 * top of percentage rollout via `@beacon/core`'s `isReleaseAvailableToDevice` rather than
 * replacing it. "custom_key" (targeting by an app-supplied device attribute rather than raw device
 * ID) is deliberately left for later — the schema already has room for it (`ruleType` is an enum
 * with that value, `config` is a free-form jsonb), but no client-side attribute to key off of has
 * been designed yet, so implementing it now would mean guessing at a shape.
 *
 * One release has at most one "allowlist" rule row — `config: { deviceIds: string[] }` — found or
 * created on first write, merged (not replaced) on subsequent adds.
 */

interface AllowlistConfig {
  deviceIds: string[];
}

function parseAllowlistConfig(config: unknown): string[] {
  if (config && typeof config === "object" && Array.isArray((config as AllowlistConfig).deviceIds)) {
    return (config as AllowlistConfig).deviceIds.filter((id): id is string => typeof id === "string");
  }
  return [];
}

async function findAllowlistRule(releaseId: string) {
  return bundlingDb.query.rolloutRules.findFirst({
    where: (t, { and: andFn, eq: eqFn }) => andFn(eqFn(t.releaseId, releaseId), eqFn(t.ruleType, "allowlist")),
  });
}

/** Read-path helper — used by `deviceApi.ts`'s `check-for-update` handler for every candidate
 *  release it considers, so a device can be canary-targeted at a release before that release is
 *  offered to anyone else via percentage at all (see `isReleaseAvailableToDevice`'s doc comment
 *  for why 0%-rollout + allowlisted must still mean "available" to that one device). */
export async function getAllowlistedDeviceIds(releaseId: string): Promise<string[]> {
  const rule = await findAllowlistRule(releaseId);
  return rule ? parseAllowlistConfig(rule.config) : [];
}

/** Adds device ids to a release's allowlist (merged into whatever's already there — repeat calls
 *  with an overlapping list are idempotent, not additive duplicates). Returns the full resulting
 *  list. */
export async function addToAllowlist(releaseId: string, deviceIds: string[]): Promise<string[]> {
  const existing = await findAllowlistRule(releaseId);
  const merged = Array.from(new Set([...(existing ? parseAllowlistConfig(existing.config) : []), ...deviceIds]));

  if (existing) {
    await bundlingDb.update(rolloutRules).set({ config: { deviceIds: merged } }).where(eq(rolloutRules.id, existing.id));
  } else {
    await bundlingDb.insert(rolloutRules).values({ releaseId, ruleType: "allowlist", config: { deviceIds: merged } });
  }
  return merged;
}

/** Removes one device id from a release's allowlist. A no-op (not an error) if the release has no
 *  allowlist rule yet, or the device id was never in it. Returns the resulting list either way. */
export async function removeFromAllowlist(releaseId: string, deviceId: string): Promise<string[]> {
  const existing = await findAllowlistRule(releaseId);
  if (!existing) return [];

  const remaining = parseAllowlistConfig(existing.config).filter((id) => id !== deviceId);
  await bundlingDb.update(rolloutRules).set({ config: { deviceIds: remaining } }).where(eq(rolloutRules.id, existing.id));
  return remaining;
}
