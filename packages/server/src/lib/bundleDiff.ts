import { diffWordsWithSpace, structuredPatch } from "diff";
import beautify from "js-beautify";
import { db } from "@beacon/db";
import { storage } from "./storage.js";

/**
 * A human-readable text diff between two release bundles, for the dashboard's "Changes" tab —
 * genuinely different from the existing `diffUrl` (`@beacon/core`'s `createBundleDiff`), which is
 * a compressed COPY/INSERT *binary* patch meant for a device to reconstruct bytes, not for a
 * person to read. Nothing before this let anyone actually see what changed between two releases;
 * `diffUrl` answers "how many bytes does a device need to download", not "what code changed".
 *
 * A real Metro release bundle (`--dev false`) is minified onto one or a handful of very long
 * lines with single-letter identifiers — diffing that text directly (even precisely, word by
 * word) renders as unreadable gibberish, because there's no line structure for a human to anchor
 * on. So before diffing, both bundles are run through `js-beautify` to restore real indentation
 * and line breaks (this is purely cosmetic re-formatting for display — it never touches what's
 * actually stored or shipped to devices), and the diff itself is line-based via `diff`'s
 * `structuredPatch` (the same algorithm behind `git diff`/GitHub's unified diff view: real hunks
 * with line numbers and a few lines of surrounding context, not the whole file). Within each
 * changed line pair, `diffWordsWithSpace` still highlights the exact words that changed — GitHub's
 * own diff view does the same "line-level hunks, word-level highlight inside them" combination.
 *
 * Honest limitation: minification can still lay out equivalent source differently between builds
 * (renamed temporaries, reordered helpers), which can make a small source change look larger than
 * it is here. This still answers "what changed in the shipped code", which is what was asked for;
 * it does not reconstruct a pre-minification source diff, since no build artifact here retains the
 * original per-file source (only the final bundle is ever uploaded).
 */

const MAX_DIFFABLE_BYTES = 2 * 1024 * 1024; // keeps beautify+diff responsive; see doc comment above
const CONTEXT_LINES = 3; // matches `git diff`'s default — enough to orient, not a wall of unchanged code

const BEAUTIFY_OPTIONS: beautify.JSBeautifyOptions = {
  indent_size: 2,
  preserve_newlines: true,
  max_preserve_newlines: 2,
  wrap_line_length: 0,
  end_with_newline: true,
  brace_style: "collapse",
};

export interface BundleDiffSegment {
  text: string;
  /** Word-level highlight within a changed line (GitHub-style); false = unchanged word inside an otherwise-changed line. */
  changed: boolean;
}

export interface BundleDiffLine {
  type: "add" | "remove" | "context";
  oldLineNumber: number | null;
  newLineNumber: number | null;
  segments: BundleDiffSegment[];
}

export interface BundleDiffHunkGroup {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: BundleDiffLine[];
}

export type BundleDiffResult =
  | { available: false; reason: string }
  | {
      available: true;
      beautified: boolean;
      stats: { linesAdded: number; linesRemoved: number };
      hunks: BundleDiffHunkGroup[];
    };

/** Storage key for a release's full bundle — matches releases.ts's own upload path convention. */
function bundleStorageKey(appId: string, channelId: string, label: number): string {
  return `${appId}/${channelId}/${label}/bundle.js`;
}

/** Finds what a release should be diffed against for display: the release its own binary patch
 *  targets, if it has one (the same "previous version" a device would already be patching from),
 *  falling back to the immediately preceding release in the same channel by label — covering
 *  releases that were uploaded as a full bundle because the binary diff wasn't smaller. */
export async function findComparisonRelease(release: {
  id: string;
  channelId: string;
  label: number;
  diffFromReleaseId: string | null;
}) {
  if (release.diffFromReleaseId) {
    const explicit = await db.query.releases.findFirst({
      where: (t, { eq: eqFn }) => eqFn(t.id, release.diffFromReleaseId!),
    });
    if (explicit) return explicit;
  }
  return (
    (await db.query.releases.findFirst({
      where: (t, { and: andFn, eq: eqFn, lt }) => andFn(eqFn(t.channelId, release.channelId), lt(t.label, release.label)),
      orderBy: (t, { desc: descFn }) => descFn(t.label),
    })) ?? null
  );
}

/** Best-effort pretty-print. `js-beautify` is a tokenizer, not a full parser, so it doesn't throw
 *  on unusual input the way a strict parser would — this try/catch is defensive, not load-bearing. */
function tryBeautify(text: string): { text: string; beautified: boolean } {
  try {
    return { text: beautify.js(text, BEAUTIFY_OPTIONS), beautified: true };
  } catch {
    return { text, beautified: false };
  }
}

/** Turns one `structuredPatch` hunk's raw unified-diff lines (each prefixed ' '/'+'/'-') into
 *  `BundleDiffLine`s with real old/new line numbers, pairing up 1:1 replace blocks (a run of
 *  removals immediately followed by a run of additions) for GitHub-style word-level highlighting
 *  within the pair. Unpaired adds/removes (block-size mismatches) fall back to whole-line highlight. */
function buildHunkLines(rawLines: string[], oldStart: number, newStart: number): BundleDiffLine[] {
  const result: BundleDiffLine[] = [];
  let oldLineNo = oldStart;
  let newLineNo = newStart;
  let i = 0;

  while (i < rawLines.length) {
    const raw = rawLines[i];
    const marker = raw[0];
    const content = raw.slice(1);

    if (marker === "\\") {
      // "\ No newline at end of file" — not a real line, ignore.
      i++;
      continue;
    }

    if (marker === " ") {
      result.push({ type: "context", oldLineNumber: oldLineNo, newLineNumber: newLineNo, segments: [{ text: content, changed: false }] });
      oldLineNo++;
      newLineNo++;
      i++;
      continue;
    }

    if (marker === "-") {
      const removals: string[] = [];
      let j = i;
      while (j < rawLines.length && rawLines[j][0] === "-") {
        removals.push(rawLines[j].slice(1));
        j++;
      }
      const additions: string[] = [];
      let k = j;
      while (k < rawLines.length && rawLines[k][0] === "+") {
        additions.push(rawLines[k].slice(1));
        k++;
      }

      const pairCount = Math.min(removals.length, additions.length);
      for (let p = 0; p < pairCount; p++) {
        const wordChanges = diffWordsWithSpace(removals[p], additions[p]);
        const removedSegments: BundleDiffSegment[] = [];
        const addedSegments: BundleDiffSegment[] = [];
        for (const change of wordChanges) {
          if (change.added) addedSegments.push({ text: change.value, changed: true });
          else if (change.removed) removedSegments.push({ text: change.value, changed: true });
          else {
            removedSegments.push({ text: change.value, changed: false });
            addedSegments.push({ text: change.value, changed: false });
          }
        }
        result.push({ type: "remove", oldLineNumber: oldLineNo, newLineNumber: null, segments: removedSegments });
        result.push({ type: "add", oldLineNumber: null, newLineNumber: newLineNo, segments: addedSegments });
        oldLineNo++;
        newLineNo++;
      }
      for (let p = pairCount; p < removals.length; p++) {
        result.push({ type: "remove", oldLineNumber: oldLineNo, newLineNumber: null, segments: [{ text: removals[p], changed: true }] });
        oldLineNo++;
      }
      for (let p = pairCount; p < additions.length; p++) {
        result.push({ type: "add", oldLineNumber: null, newLineNumber: newLineNo, segments: [{ text: additions[p], changed: true }] });
        newLineNo++;
      }
      i = k;
      continue;
    }

    // marker === "+" with no preceding "-" run (pure insertion).
    result.push({ type: "add", oldLineNumber: null, newLineNumber: newLineNo, segments: [{ text: content, changed: true }] });
    newLineNo++;
    i++;
  }

  return result;
}

export async function computeBundleDiff(
  appId: string,
  release: { channelId: string; label: number; bundleSize: number },
  comparedTo: { channelId: string; label: number; bundleSize: number },
): Promise<BundleDiffResult> {
  if (release.bundleSize > MAX_DIFFABLE_BYTES || comparedTo.bundleSize > MAX_DIFFABLE_BYTES) {
    const mb = (MAX_DIFFABLE_BYTES / (1024 * 1024)).toFixed(0);
    return { available: false, reason: `Bundle too large to diff for viewing (over ${mb} MB) — download both bundles directly to compare.` };
  }

  let oldText: string;
  let newText: string;
  try {
    const [oldBuf, newBuf] = await Promise.all([
      storage.download(bundleStorageKey(appId, comparedTo.channelId, comparedTo.label)),
      storage.download(bundleStorageKey(appId, release.channelId, release.label)),
    ]);
    oldText = oldBuf.toString("utf-8");
    newText = newBuf.toString("utf-8");
  } catch {
    return { available: false, reason: "One or both bundles are no longer available in storage." };
  }

  // Cheap binary-content sniff: a real bundle is always JS text, but this stays defensive rather
  // than assuming — the U+FFFD replacement character appears wherever utf-8 decoding hit bytes
  // that aren't valid utf-8, which genuine JS source/output never contains.
  if (oldText.includes("�") || newText.includes("�")) {
    return { available: false, reason: "Bundle content doesn't look like valid text — can't render a text diff." };
  }

  const oldBeautified = tryBeautify(oldText);
  const newBeautified = tryBeautify(newText);

  const patch = structuredPatch(
    "previous",
    "current",
    oldBeautified.text,
    newBeautified.text,
    undefined,
    undefined,
    { context: CONTEXT_LINES },
  );

  let linesAdded = 0;
  let linesRemoved = 0;
  const hunks: BundleDiffHunkGroup[] = patch.hunks.map((hunk) => {
    for (const line of hunk.lines) {
      if (line[0] === "+") linesAdded++;
      else if (line[0] === "-") linesRemoved++;
    }
    return {
      oldStart: hunk.oldStart,
      oldLines: hunk.oldLines,
      newStart: hunk.newStart,
      newLines: hunk.newLines,
      lines: buildHunkLines(hunk.lines, hunk.oldStart, hunk.newStart),
    };
  });

  return {
    available: true,
    beautified: oldBeautified.beautified && newBeautified.beautified,
    stats: { linesAdded, linesRemoved },
    hunks,
  };
}
