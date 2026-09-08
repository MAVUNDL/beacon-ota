import { describe, expect, it } from "vitest";
import { computeRampedPercentage, isRampComplete } from "./rolloutRamp.js";

const HOUR_MS = 60 * 60 * 1000;

describe("computeRampedPercentage", () => {
  it("returns the starting percentage at the moment the ramp begins", () => {
    const startedAt = new Date("2026-01-01T00:00:00Z");
    const value = computeRampedPercentage({ fromPercentage: 10, toPercentage: 100, durationMs: 2 * HOUR_MS, startedAt }, startedAt);
    expect(value).toBe(10);
  });

  it("is roughly halfway between from and to at the halfway point in time", () => {
    const startedAt = new Date("2026-01-01T00:00:00Z");
    const halfway = new Date(startedAt.getTime() + HOUR_MS);
    const value = computeRampedPercentage({ fromPercentage: 10, toPercentage: 100, durationMs: 2 * HOUR_MS, startedAt }, halfway);
    expect(value).toBe(55); // 10 + (100-10)*0.5
  });

  it("reaches exactly the target percentage once the duration has fully elapsed", () => {
    const startedAt = new Date("2026-01-01T00:00:00Z");
    const finished = new Date(startedAt.getTime() + 2 * HOUR_MS);
    const value = computeRampedPercentage({ fromPercentage: 10, toPercentage: 100, durationMs: 2 * HOUR_MS, startedAt }, finished);
    expect(value).toBe(100);
  });

  it("never overshoots the target even long after the ramp should have finished", () => {
    const startedAt = new Date("2026-01-01T00:00:00Z");
    const wayLater = new Date(startedAt.getTime() + 10 * HOUR_MS);
    const value = computeRampedPercentage({ fromPercentage: 10, toPercentage: 100, durationMs: 2 * HOUR_MS, startedAt }, wayLater);
    expect(value).toBe(100);
  });

  it("supports ramping down, not just up", () => {
    const startedAt = new Date("2026-01-01T00:00:00Z");
    const halfway = new Date(startedAt.getTime() + HOUR_MS);
    const value = computeRampedPercentage({ fromPercentage: 50, toPercentage: 10, durationMs: 2 * HOUR_MS, startedAt }, halfway);
    expect(value).toBe(30); // 50 + (10-50)*0.5
  });

  it("clamps to the starting percentage for a timestamp before the ramp began (clock skew safety)", () => {
    const startedAt = new Date("2026-01-01T01:00:00Z");
    const before = new Date("2026-01-01T00:00:00Z");
    const value = computeRampedPercentage({ fromPercentage: 20, toPercentage: 80, durationMs: HOUR_MS, startedAt }, before);
    expect(value).toBe(20);
  });
});

describe("isRampComplete", () => {
  it("is false before the duration has elapsed", () => {
    const startedAt = new Date("2026-01-01T00:00:00Z");
    const almostDone = new Date(startedAt.getTime() + HOUR_MS - 1);
    expect(isRampComplete({ startedAt, durationMs: HOUR_MS }, almostDone)).toBe(false);
  });

  it("is true exactly at the duration boundary and beyond", () => {
    const startedAt = new Date("2026-01-01T00:00:00Z");
    const exactlyDone = new Date(startedAt.getTime() + HOUR_MS);
    const wellPast = new Date(startedAt.getTime() + 5 * HOUR_MS);
    expect(isRampComplete({ startedAt, durationMs: HOUR_MS }, exactlyDone)).toBe(true);
    expect(isRampComplete({ startedAt, durationMs: HOUR_MS }, wellPast)).toBe(true);
  });
});
