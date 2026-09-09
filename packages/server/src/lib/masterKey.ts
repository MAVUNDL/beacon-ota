import { decryptAESGCM, encryptAESGCM } from "@beacon/core";
import { env } from "../env.js";

const masterKey = Buffer.from(env.BEACON_MASTER_KEY, "hex");

/** Encrypts an app's Ed25519 private key (PEM text) for storage in `apps.signing_private_key_encrypted`. */
export function encryptPrivateKey(privateKeyPem: string): string {
  const { ciphertext, iv, authTag } = encryptAESGCM(masterKey, Buffer.from(privateKeyPem, "utf8"));
  return [iv.toString("base64"), authTag.toString("base64"), ciphertext.toString("base64")].join(".");
}

export function decryptPrivateKey(stored: string): string {
  const [ivB64, authTagB64, ciphertextB64] = stored.split(".");
  if (!ivB64 || !authTagB64 || !ciphertextB64) throw new Error("decryptPrivateKey: malformed stored value");
  const plaintext = decryptAESGCM(
    masterKey,
    Buffer.from(ciphertextB64, "base64"),
    Buffer.from(ivB64, "base64"),
    Buffer.from(authTagB64, "base64"),
  );
  return plaintext.toString("utf8");
}

/**
 * The same AES-256-GCM scheme as `encryptPrivateKey`/`decryptPrivateKey` above, generalized for
 * `credentials.encryptedPayload` (see `packages/db/src/schema/postgres.ts`'s doc comment on that
 * table) — a database connection string today, whatever the next integration's secret looks like
 * tomorrow. Deliberately the exact same format (dot-joined base64 iv/authTag/ciphertext) rather
 * than a second, subtly-different encryption helper: one master key, one scheme, everywhere this
 * codebase encrypts something at rest.
 */
export function encryptSecret(plaintext: string): string {
  const { ciphertext, iv, authTag } = encryptAESGCM(masterKey, Buffer.from(plaintext, "utf8"));
  return [iv.toString("base64"), authTag.toString("base64"), ciphertext.toString("base64")].join(".");
}

export function decryptSecret(stored: string): string {
  const [ivB64, authTagB64, ciphertextB64] = stored.split(".");
  if (!ivB64 || !authTagB64 || !ciphertextB64) throw new Error("decryptSecret: malformed stored value");
  const plaintext = decryptAESGCM(
    masterKey,
    Buffer.from(ciphertextB64, "base64"),
    Buffer.from(ivB64, "base64"),
    Buffer.from(authTagB64, "base64"),
  );
  return plaintext.toString("utf8");
}
