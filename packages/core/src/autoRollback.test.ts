import { describe, expect, it } from "vitest";
import { shouldAutoRollback } from "./autoRollback.js";
import type { DeploymentEvent } from "@beacon/shared";

type E = Pick<DeploymentEvent, "eventType" | "createdAt">;

function eventsAt(now: number, successes: number, crashes: number): E[] {
  const events: E[] = [];
  for (let i = 0; i < successes; i++) events.push({ eventType: "apply_success", createdAt: new Date(now) });
  for (let i = 0; i < crashes; i++) events.push({ eventType: "crash_detected", createdAt: new Date(now) });
  return events;
}

describe("shouldAutoRollback", () => {
  const now = Date.now();

  it("does not roll back below the minimum sample size, even at 100% crash rate", () => {
    const result = shouldAutoRollback(eventsAt(now, 0, 5), { now: () => now });
    expect(result.shouldRollback).toBe(false);
  });

  it("does not roll back when crash rate is below threshold", () => {
    const result = shouldAutoRollback(eventsAt(now, 95, 2), { now: () => now });
    expect(result.shouldRollback).toBe(false);
    expect(result.crashRate).toBeLessThan(0.05);
  });

  it("rolls back once crash rate crosses the threshold with enough samples", () => {
    const result = shouldAutoRollback(eventsAt(now, 90, 10), { now: () => now });
    expect(result.sampleSize).toBe(100);
    expect(result.crashRate).toBeCloseTo(0.1);
    expect(result.shouldRollback).toBe(true);
  });

  it("ignores events outside the observation window", () => {
    const stale = eventsAt(now - 10 * 60 * 1000, 0, 50); // way outside the 5 min window
    const fresh = eventsAt(now, 20, 0);
    const result = shouldAutoRollback([...stale, ...fresh], { now: () => now });
    expect(result.sampleSize).toBe(20);
    expect(result.shouldRollback).toBe(false);
  });

  it("respects custom thresholds", () => {
    const result = shouldAutoRollback(eventsAt(now, 80, 20), {
      now: () => now,
      minSampleSize: 5,
      crashRateThreshold: 0.5,
    });
    expect(result.shouldRollback).toBe(false); // 20% < 50% custom threshold
  });
});
