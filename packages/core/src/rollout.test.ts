import { describe, expect, it } from "vitest";
import { assignRollout } from "./rollout.js";

describe("assignRollout", () => {
  it("is deterministic for the same device+release", () => {
    const a = assignRollout("device-123", "release-abc", 50);
    const b = assignRollout("device-123", "release-abc", 50);
    expect(a).toBe(b);
  });

  it("never includes anyone at 0%", () => {
    for (let i = 0; i < 200; i++) {
      expect(assignRollout(`device-${i}`, "release-x", 0)).toBe(false);
    }
  });

  it("always includes everyone at 100%", () => {
    for (let i = 0; i < 200; i++) {
      expect(assignRollout(`device-${i}`, "release-x", 100)).toBe(true);
    }
  });

  it("monotonically grows the included set as percentage ramps up (no reshuffling)", () => {
    const devices = Array.from({ length: 500 }, (_, i) => `device-${i}`);
    const at10 = new Set(devices.filter((d) => assignRollout(d, "release-y", 10)));
    const at50 = new Set(devices.filter((d) => assignRollout(d, "release-y", 50)));
    const at100 = new Set(devices.filter((d) => assignRollout(d, "release-y", 100)));

    for (const d of at10) expect(at50.has(d)).toBe(true);
    for (const d of at50) expect(at100.has(d)).toBe(true);
  });

  it("lands roughly on the target percentage over a large device population", () => {
    const devices = Array.from({ length: 5000 }, (_, i) => `device-${i}`);
    const included = devices.filter((d) => assignRollout(d, "release-z", 30)).length;
    const ratio = included / devices.length;
    expect(ratio).toBeGreaterThan(0.25);
    expect(ratio).toBeLessThan(0.35);
  });
});
