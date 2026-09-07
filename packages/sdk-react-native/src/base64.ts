/**
 * Minimal, dependency-free base64 <-> bytes codec.
 *
 * Why not `Buffer` or `atob`/`btoa`? This file runs in the JS layer, which per the task brief
 * must not assume Node built-ins (`Buffer` is a Node global some RN apps polyfill via the
 * `buffer` package, but it is not guaranteed present under Hermes), and `atob`/`btoa` are only
 * reliably available starting RN 0.74's JSI-based `Global` polyfills — supporting older RN
 * versions (`peerDependencies` allows `>=0.73.0`) means not depending on them either. This tiny
 * codec is the same handful of lines every one of those polyfills uses internally.
 */

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const CHAR_TO_INDEX: Record<string, number> = {};
for (let i = 0; i < ALPHABET.length; i++) CHAR_TO_INDEX[ALPHABET[i]!] = i;

export function base64ToBytes(base64: string): Uint8Array {
  const clean = base64.replace(/[\r\n\s]/g, "");
  const padMatch = clean.match(/=*$/);
  const padLength = padMatch ? padMatch[0].length : 0;
  const withoutPad = clean.slice(0, clean.length - padLength);

  const byteLength = Math.floor((withoutPad.length * 6) / 8);
  const out = new Uint8Array(byteLength);

  let bitBuffer = 0;
  let bitCount = 0;
  let outIndex = 0;
  for (let i = 0; i < withoutPad.length; i++) {
    const char = withoutPad[i]!;
    const value = CHAR_TO_INDEX[char];
    if (value === undefined) throw new Error(`base64ToBytes: invalid base64 character "${char}"`);
    bitBuffer = (bitBuffer << 6) | value;
    bitCount += 6;
    if (bitCount >= 8) {
      bitCount -= 8;
      out[outIndex++] = (bitBuffer >> bitCount) & 0xff;
    }
  }
  return out;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let result = "";
  let i = 0;
  for (; i + 3 <= bytes.length; i += 3) {
    const chunk = (bytes[i]! << 16) | (bytes[i + 1]! << 8) | bytes[i + 2]!;
    result +=
      ALPHABET[(chunk >> 18) & 0x3f] +
      ALPHABET[(chunk >> 12) & 0x3f] +
      ALPHABET[(chunk >> 6) & 0x3f] +
      ALPHABET[chunk & 0x3f];
  }
  const remaining = bytes.length - i;
  if (remaining === 1) {
    const chunk = bytes[i]! << 16;
    result += ALPHABET[(chunk >> 18) & 0x3f] + ALPHABET[(chunk >> 12) & 0x3f] + "==";
  } else if (remaining === 2) {
    const chunk = (bytes[i]! << 16) | (bytes[i + 1]! << 8);
    result +=
      ALPHABET[(chunk >> 18) & 0x3f] + ALPHABET[(chunk >> 12) & 0x3f] + ALPHABET[(chunk >> 6) & 0x3f] + "=";
  }
  return result;
}
