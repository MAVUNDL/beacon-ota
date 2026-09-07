import { describe, expect, it } from "vitest";
import { applyBundlePatch, createBundleDiff, sha256Hex } from "./delta.js";

function randomBuffer(size: number, seed: number): Buffer {
  const buf = Buffer.alloc(size);
  let x = seed || 1;
  for (let i = 0; i < size; i++) {
    // xorshift32 — deterministic "random" bytes so tests are reproducible.
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    buf[i] = x & 0xff;
  }
  return buf;
}

describe("createBundleDiff / applyBundlePatch", () => {
  it("round-trips when new == old (no-op patch)", () => {
    const bundle = Buffer.from("a".repeat(5000), "utf8");
    const patch = createBundleDiff(bundle, bundle);
    const result = applyBundlePatch(bundle, patch);
    expect(result.equals(bundle)).toBe(true);
  });

  it("round-trips a small edit in the middle of a large bundle, and the patch is much smaller than the bundle", () => {
    const old = randomBuffer(200_000, 42);
    const next = Buffer.from(old);
    // Simulate a typical JS bundle release: a small function body changed, rest untouched.
    next.write("PATCHED_REGION_".repeat(20), 100_000, "utf8");

    const patch = createBundleDiff(old, next);
    const result = applyBundlePatch(old, patch);

    expect(result.equals(next)).toBe(true);
    expect(sha256Hex(result)).toBe(sha256Hex(next));
    expect(patch.length).toBeLessThan(next.length / 4);
  });

  it("round-trips when bytes are appended", () => {
    const old = randomBuffer(10_000, 7);
    const next = Buffer.concat([old, Buffer.from("appended tail content", "utf8")]);
    const patch = createBundleDiff(old, next);
    expect(applyBundlePatch(old, patch).equals(next)).toBe(true);
  });

  it("round-trips when bytes are removed", () => {
    const old = randomBuffer(10_000, 99);
    const next = Buffer.concat([old.subarray(0, 2000), old.subarray(5000)]);
    const patch = createBundleDiff(old, next);
    expect(applyBundlePatch(old, patch).equals(next)).toBe(true);
  });

  it("round-trips a completely unrelated new bundle (falls back to a full literal patch)", () => {
    const old = randomBuffer(5_000, 1);
    const next = randomBuffer(6_000, 2);
    const patch = createBundleDiff(old, next);
    expect(applyBundlePatch(old, patch).equals(next)).toBe(true);
  });

  it("round-trips an empty old bundle (first-ever release, no diff base)", () => {
    const old = Buffer.alloc(0);
    const next = Buffer.from("first release bundle contents", "utf8");
    const patch = createBundleDiff(old, next);
    expect(applyBundlePatch(old, patch).equals(next)).toBe(true);
  });

  it("rejects a patch applied against the wrong base bundle", () => {
    const old = randomBuffer(2_000, 3);
    const next = randomBuffer(2_000, 4);
    const patch = createBundleDiff(old, next);
    const wrongOld = randomBuffer(2_500, 5);
    expect(() => applyBundlePatch(wrongOld, patch)).toThrow(/size mismatch/);
  });
});
