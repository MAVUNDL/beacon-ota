/**
 * Bundle integrity & authenticity: every stored bundle/diff is Ed25519-signed at publish time,
 * and the RN SDK verifies the signature against the app's known public key before applying an
 * update (packages/sdk-react-native). Node's built-in `node:crypto` has native Ed25519 support
 * (RFC 8032) since Node 12 — no external crypto dependency needed.
 */

import {
  generateKeyPairSync,
  sign as cryptoSign,
  verify as cryptoVerify,
  createCipheriv,
  createDecipheriv,
  randomBytes,
} from "node:crypto";

export interface Ed25519KeyPairPem {
  publicKey: string;
  privateKey: string;
}

/** Generates a new Ed25519 signing keypair, PEM-encoded (used by `beacon keygen`). */
export function generateSigningKeyPair(): Ed25519KeyPairPem {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  return {
    publicKey: publicKey.export({ type: "spki", format: "pem" }).toString(),
    privateKey: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
  };
}

export function signBundle(privateKeyPem: string, buf: Buffer): string {
  const signature = cryptoSign(null, buf, privateKeyPem);
  return signature.toString("base64");
}

export function verifyBundle(publicKeyPem: string, buf: Buffer, signatureBase64: string): boolean {
  try {
    return cryptoVerify(null, buf, publicKeyPem, Buffer.from(signatureBase64, "base64"));
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Optional at-rest encryption (AES-256-GCM) for bundles stored in an untrusted/shared bucket.
// ---------------------------------------------------------------------------

const AES_ALGO = "aes-256-gcm";

export function encryptAESGCM(key: Buffer, plaintext: Buffer): { ciphertext: Buffer; iv: Buffer; authTag: Buffer } {
  if (key.length !== 32) throw new Error("encryptAESGCM: key must be 32 bytes (AES-256)");
  const iv = randomBytes(12);
  const cipher = createCipheriv(AES_ALGO, key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return { ciphertext, iv, authTag: cipher.getAuthTag() };
}

export function decryptAESGCM(key: Buffer, ciphertext: Buffer, iv: Buffer, authTag: Buffer): Buffer {
  if (key.length !== 32) throw new Error("decryptAESGCM: key must be 32 bytes (AES-256)");
  const decipher = createDecipheriv(AES_ALGO, key, iv);
  decipher.setAuthTag(authTag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}
