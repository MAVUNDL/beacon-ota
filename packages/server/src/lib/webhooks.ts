/**
 * Fires a best-effort HTTP POST when a release rolls back — manually (an operator clicked
 * "Rollback") or automatically (the crash-rate evaluator in @beacon/core's `shouldAutoRollback`
 * tripped). Previously nothing in this codebase notified anyone of anything: no webhook, no
 * email, no Slack message existed for any event at all, so a 2am automatic rollback had no way to
 * reach a human faster than them noticing the dashboard.
 *
 * Deliberately never throws and never blocks whatever real work (the rollback itself, self-healing
 * recovery) is happening around it — a misconfigured or unreachable webhook URL must never be able
 * to affect whether a rollback actually completes. This is a side-channel notification, not part
 * of the rollback's own correctness.
 */

export interface RollbackWebhookPayload {
  event: "rollback_manual" | "rollback_auto";
  app: { id: string; slug: string; name: string };
  release: { id: string; label: number; channelId: string };
  /** Present only for `rollback_auto` — the crash-rate verdict that triggered it. */
  reason?: { crashRate: number; sampleSize: number; crashCount: number };
  /** Non-null when self-healing found a last-known-good release to re-ship — see
   *  `releaseRecovery.ts`'s `autoHealRollback`. */
  recoveryRelease: { id: string; label: number } | null;
  occurredAt: string;
}

export async function notifyRollback(webhookUrl: string | null, payload: RollbackWebhookPayload): Promise<void> {
  if (!webhookUrl) return;
  try {
    await fetch(webhookUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
      // A slow or hanging endpoint must not hold up the request that triggered this — 5s is
      // generous for a webhook receiver (Slack/Discord/a generic HTTP endpoint) to 200 back.
      signal: AbortSignal.timeout(5000),
    });
  } catch {
    // Intentionally swallowed. A future iteration could log failures somewhere queryable (the
    // existing deploymentEvents table isn't the right home — this isn't a device event) or retry
    // with backoff; out of scope for a first pass at "notify someone at all".
  }
}
