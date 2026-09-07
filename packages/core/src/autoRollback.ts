import { AUTO_ROLLBACK_DEFAULTS, type DeploymentEvent } from "@beacon/shared";

export interface AutoRollbackOptions {
  minSampleSize?: number;
  crashRateThreshold?: number;
  observationWindowMs?: number;
  /** Injectable for tests; defaults to `Date.now`. */
  now?: () => number;
}

export interface AutoRollbackResult {
  shouldRollback: boolean;
  crashCount: number;
  sampleSize: number;
  crashRate: number;
}

/**
 * Decides whether a release's crash rate justifies an automatic rollback.
 *
 * Called by the server (packages/server) every time a `crash_detected` event lands, against
 * the recent `deployment_events` window for that release. This is what makes the "crash-aware
 * rollback" feature true auto-rollback rather than merely a manual button: an operator ramps a
 * release to a small rollout percentage, and if the SDK's boot-time crash reporting shows an
 * elevated crash rate among those early adopters, the release is paused server-side before it
 * reaches the rest of the rollout — no human has to be watching a dashboard at 2am.
 */
export function shouldAutoRollback(
  events: Pick<DeploymentEvent, "eventType" | "createdAt">[],
  options: AutoRollbackOptions = {},
): AutoRollbackResult {
  const minSampleSize = options.minSampleSize ?? AUTO_ROLLBACK_DEFAULTS.minSampleSize;
  const crashRateThreshold = options.crashRateThreshold ?? AUTO_ROLLBACK_DEFAULTS.crashRateThreshold;
  const observationWindowMs = options.observationWindowMs ?? AUTO_ROLLBACK_DEFAULTS.observationWindowMs;
  const now = (options.now ?? Date.now)();
  const windowStart = now - observationWindowMs;

  let successCount = 0;
  let crashCount = 0;

  for (const event of events) {
    const t = event.createdAt.getTime();
    if (t < windowStart) continue;
    if (event.eventType === "apply_success") successCount++;
    else if (event.eventType === "crash_detected") crashCount++;
  }

  const sampleSize = successCount + crashCount;
  const crashRate = sampleSize > 0 ? crashCount / sampleSize : 0;
  const shouldRollback = sampleSize >= minSampleSize && crashRate >= crashRateThreshold;

  return { shouldRollback, crashCount, sampleSize, crashRate };
}
