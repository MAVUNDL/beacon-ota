import { describe, expect, it } from "vitest";
import { generateApiKey, hashApiKey, hashPassword, verifyPassword } from "./auth.js";

describe("password hashing", () => {
  it("verifies a correct password and rejects an incorrect one", () => {
    const stored = hashPassword("correct horse battery staple");
    expect(verifyPassword("correct horse battery staple", stored)).toBe(true);
    expect(verifyPassword("wrong password", stored)).toBe(false);
  });

  it("uses a fresh salt each time, so two hashes of the same password differ", () => {
    const a = hashPassword("same-password");
    const b = hashPassword("same-password");
    expect(a).not.toBe(b);
    expect(verifyPassword("same-password", a)).toBe(true);
    expect(verifyPassword("same-password", b)).toBe(true);
  });

  it("rejects malformed stored hashes instead of throwing", () => {
    expect(verifyPassword("anything", "not-a-valid-stored-hash")).toBe(false);
  });
});

describe("API keys", () => {
  it("produces a key whose hash matches independently re-hashing the full key", () => {
    const { fullKey, hash } = generateApiKey();
    expect(hashApiKey(fullKey)).toBe(hash);
  });

  it("prefixes are stable and derived from the full key", () => {
    const { fullKey, prefix } = generateApiKey();
    expect(fullKey.startsWith(prefix)).toBe(true);
  });

  it("generates unique keys on each call", () => {
    const a = generateApiKey();
    const b = generateApiKey();
    expect(a.fullKey).not.toBe(b.fullKey);
    expect(a.hash).not.toBe(b.hash);
  });
});
