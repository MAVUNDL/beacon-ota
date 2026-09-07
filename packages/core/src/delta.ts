/**
 * Beacon Delta Format v1 — a dependency-free binary diff/patch codec used to turn a full JS
 * bundle update into a small patch against the previous release's bundle (Stallion calls this
 * "patch updates"; this is Beacon's implementation of the same idea).
 *
 * This is intentionally NOT the classic bsdiff/bspatch on-disk format (that needs a suffix-array
 * search over the whole old file and a bzip2 stream). Instead it's a rolling-hash, block-matching
 * LZ-style delta — conceptually the same family as rsync/xdelta: find long runs of `newBuf` that
 * already exist somewhere in `oldBuf` and encode them as (copy oldOffset,length) instructions,
 * encoding everything else as literal (insert) bytes. For React Native bundles — where a release
 * typically changes a small fraction of the file — this reliably produces a patch far smaller
 * than the full bundle, without any native build step (portable across every Docker base image).
 *
 * Round-trip correctness is covered by packages/core/src/delta.test.ts.
 */

import { createHash } from "node:crypto";
import { brotliCompressSync, brotliDecompressSync, constants as zlibConstants } from "node:zlib";

const MAGIC = Buffer.from("BDF1", "ascii");
const BLOCK_SIZE = 64;
/** Minimum run length worth encoding as a COPY instead of literal bytes (op overhead is 9 bytes). */
const MIN_MATCH = 16;

const OP_COPY = 0;
const OP_INSERT = 1;

/** FNV-1a 64-bit-ish hash (kept in 32 bits, more than enough as a pre-filter before byte-compare). */
function hashBlock(buf: Buffer, offset: number, length: number): number {
  let hash = 0x811c9dc5;
  const end = offset + length;
  for (let i = offset; i < end; i++) {
    hash ^= buf[i]!;
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function buildBlockIndex(oldBuf: Buffer): Map<number, number[]> {
  const index = new Map<number, number[]>();
  const lastBlockStart = oldBuf.length - BLOCK_SIZE;
  for (let offset = 0; offset <= lastBlockStart; offset += BLOCK_SIZE) {
    const h = hashBlock(oldBuf, offset, BLOCK_SIZE);
    const list = index.get(h);
    if (list) list.push(offset);
    else index.set(h, [offset]);
  }
  return index;
}

function extendMatch(oldBuf: Buffer, newBuf: Buffer, oldStart: number, newStart: number): number {
  let length = 0;
  const maxLength = Math.min(oldBuf.length - oldStart, newBuf.length - newStart);
  while (length < maxLength && oldBuf[oldStart + length] === newBuf[newStart + length]) {
    length++;
  }
  return length;
}

type Op =
  | { type: typeof OP_COPY; oldOffset: number; length: number }
  | { type: typeof OP_INSERT; bytes: Buffer };

function computeOps(oldBuf: Buffer, newBuf: Buffer): Op[] {
  const ops: Op[] = [];
  if (oldBuf.length < BLOCK_SIZE) {
    // Nothing to index against — the whole new buffer is a literal insert.
    if (newBuf.length > 0) ops.push({ type: OP_INSERT, bytes: newBuf });
    return ops;
  }

  const index = buildBlockIndex(oldBuf);
  let pos = 0;
  let literalStart = 0;

  const flushLiteral = (upTo: number) => {
    if (upTo > literalStart) {
      ops.push({ type: OP_INSERT, bytes: newBuf.subarray(literalStart, upTo) });
    }
  };

  while (pos + BLOCK_SIZE <= newBuf.length) {
    const h = hashBlock(newBuf, pos, BLOCK_SIZE);
    const candidates = index.get(h);
    let bestOffset = -1;
    let bestLength = 0;

    if (candidates) {
      for (const oldOffset of candidates) {
        if (
          oldBuf.subarray(oldOffset, oldOffset + BLOCK_SIZE).equals(
            newBuf.subarray(pos, pos + BLOCK_SIZE),
          )
        ) {
          const length = extendMatch(oldBuf, newBuf, oldOffset, pos);
          if (length > bestLength) {
            bestLength = length;
            bestOffset = oldOffset;
          }
        }
      }
    }

    if (bestOffset >= 0 && bestLength >= MIN_MATCH) {
      flushLiteral(pos);
      ops.push({ type: OP_COPY, oldOffset: bestOffset, length: bestLength });
      pos += bestLength;
      literalStart = pos;
    } else {
      pos += 1;
    }
  }

  flushLiteral(newBuf.length);
  return ops;
}

/** Produces a patch that turns `oldBuf` into `newBuf` when passed to {@link applyBundlePatch}. */
export function createBundleDiff(oldBuf: Buffer, newBuf: Buffer): Buffer {
  const ops = computeOps(oldBuf, newBuf);

  const parts: Buffer[] = [];
  const header = Buffer.alloc(4 + 4 + 4 + 4);
  header.set(MAGIC, 0);
  header.writeUInt32LE(oldBuf.length, 4);
  header.writeUInt32LE(newBuf.length, 8);
  header.writeUInt32LE(ops.length, 12);
  parts.push(header);

  for (const op of ops) {
    if (op.type === OP_COPY) {
      const buf = Buffer.alloc(1 + 4 + 4);
      buf.writeUInt8(OP_COPY, 0);
      buf.writeUInt32LE(op.oldOffset, 1);
      buf.writeUInt32LE(op.length, 5);
      parts.push(buf);
    } else {
      const prefix = Buffer.alloc(1 + 4);
      prefix.writeUInt8(OP_INSERT, 0);
      prefix.writeUInt32LE(op.bytes.length, 1);
      parts.push(prefix, op.bytes);
    }
  }

  const raw = Buffer.concat(parts);
  // Brotli squeezes the literal (INSERT) runs further; COPY-heavy patches barely compress more.
  return brotliCompressSync(raw, {
    params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 9 },
  });
}

/** Reconstructs the new bundle from the previous release's bundle and a patch from {@link createBundleDiff}. */
export function applyBundlePatch(oldBuf: Buffer, patchBuf: Buffer): Buffer {
  const raw = brotliDecompressSync(patchBuf);

  if (!raw.subarray(0, 4).equals(MAGIC)) {
    throw new Error("Beacon delta patch: bad magic header — patch is corrupt or wrong format");
  }
  const oldSize = raw.readUInt32LE(4);
  const newSize = raw.readUInt32LE(8);
  const opCount = raw.readUInt32LE(12);

  if (oldSize !== oldBuf.length) {
    throw new Error(
      `Beacon delta patch: old bundle size mismatch (patch expects ${oldSize} bytes, got ${oldBuf.length}) — patch was likely built from a different base release`,
    );
  }

  const out = Buffer.alloc(newSize);
  let outPos = 0;
  let readPos = 16;

  for (let i = 0; i < opCount; i++) {
    const opType = raw.readUInt8(readPos);
    readPos += 1;
    if (opType === OP_COPY) {
      const oldOffset = raw.readUInt32LE(readPos);
      readPos += 4;
      const length = raw.readUInt32LE(readPos);
      readPos += 4;
      oldBuf.copy(out, outPos, oldOffset, oldOffset + length);
      outPos += length;
    } else if (opType === OP_INSERT) {
      const length = raw.readUInt32LE(readPos);
      readPos += 4;
      raw.copy(out, outPos, readPos, readPos + length);
      readPos += length;
      outPos += length;
    } else {
      throw new Error(`Beacon delta patch: unknown op type ${opType} at byte ${readPos - 1}`);
    }
  }

  if (outPos !== newSize) {
    throw new Error(
      `Beacon delta patch: reconstructed size ${outPos} does not match expected ${newSize}`,
    );
  }

  return out;
}

export function sha256Hex(buf: Buffer): string {
  return createHash("sha256").update(buf).digest("hex");
}
