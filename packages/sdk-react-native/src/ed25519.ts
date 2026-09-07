/**
 * Bundle signature verification — done in pure JS, not native.
 *
 * `@noble/curves` is a pure-TS/JS implementation with zero native bindings, so it works
 * unmodified under Hermes/JSC. That means signature verification (a CPU-cheap, single-shot
 * operation on an already-in-memory buffer) doesn't need a native module at all — unlike brotli
 * decompression and the COPY/INSERT patch loop, which stay native for performance on
 * multi-megabyte bundles (see NativeBeaconUpdater.ts). This mirrors how the server side signs:
 * `packages/core/src/signing.ts` uses Node's `crypto.sign(null, buf, privateKeyPem)`, which is
 * RFC 8032 Ed25519 — the exact same scheme `@noble/curves/ed25519` implements.
 */
import { ed25519 } from "@noble/curves/ed25519";
import { base64ToBytes } from "./base64";

/**
 * Ed25519 SPKI (`subjectPublicKeyInfo`) DER, PEM-encoded, is always exactly 44 bytes: a fixed
 * 12-byte ASN.1 prefix (OID `1.3.101.112` for Ed25519, RFC 8410) followed by the 32-byte raw
 * public key. Node's `crypto.generateKeyPairSync("ed25519")` + `.export({ type: "spki", format:
 * "pem" })` (used by `packages/core/src/signing.ts#generateSigningKeyPair`) always produces this
 * exact structure, so — rather than pulling in a full ASN.1 parser just for one fixed-shape
 * message — we can just take the last 32 bytes of the decoded DER.
 */
const SPKI_ED25519_PREFIX_LENGTH = 12;
const RAW_PUBLIC_KEY_LENGTH = 32;

export function parseEd25519PublicKeyFromPem(pem: string): Uint8Array {
  const body = pem
    .replace(/-----BEGIN [^-]+-----/, "")
    .replace(/-----END [^-]+-----/, "")
    .trim();
  const der = base64ToBytes(body);

  if (der.length === RAW_PUBLIC_KEY_LENGTH) {
    // Already a raw 32-byte key (e.g. supplied directly instead of as SPKI PEM) — accept as-is.
    return der;
  }
  if (der.length !== SPKI_ED25519_PREFIX_LENGTH + RAW_PUBLIC_KEY_LENGTH) {
    throw new Error(
      `parseEd25519PublicKeyFromPem: expected a ${SPKI_ED25519_PREFIX_LENGTH + RAW_PUBLIC_KEY_LENGTH}-byte ` +
        `Ed25519 SPKI DER blob (or a raw ${RAW_PUBLIC_KEY_LENGTH}-byte key), got ${der.length} bytes — ` +
        "is `publicKeyPem` really an Ed25519 SPKI public key PEM from `beacon keygen`?",
    );
  }
  return der.subarray(SPKI_ED25519_PREFIX_LENGTH);
}

/**
 * Verifies `signatureBase64` (as produced by `packages/core/src/signing.ts#signBundle`, i.e.
 * Node's raw 64-byte Ed25519 signature, base64-encoded — no DER wrapping) over `bundleBytes`
 * against the app's known public key.
 *
 * IMPORTANT: `bundleBytes` must be the fully reconstructed bundle — for a diff-delivered update
 * that means *after* `applyDiffPatch` has turned the patch + old bundle back into the new
 * bundle, never the raw patch bytes. The server signs `newBundle` in
 * `packages/server/src/routes/releases.ts`, not the diff.
 */
export function verifyBundleSignature(
  publicKeyPem: string,
  bundleBytes: Uint8Array,
  signatureBase64: string,
): boolean {
  try {
    const publicKey = parseEd25519PublicKeyFromPem(publicKeyPem);
    const signature = base64ToBytes(signatureBase64);
    if (signature.length !== 64) return false; // malformed — Ed25519 signatures are always 64 bytes
    // `zip215: false` opts into strict RFC 8032 validation (rejects non-canonical points/scalars)
    // rather than @noble's more permissive ZIP-215 default — matching Node's `crypto.verify`
    // semantics as closely as possible, since that's what signed the bundle server-side.
    return ed25519.verify(signature, bundleBytes, publicKey, { zip215: false });
  } catch {
    // Any parse/verify error is a verification failure, never a thrown exception — callers treat
    // "not verified" uniformly whether the signature was wrong or merely malformed.
    return false;
  }
}
