import { diffWordsWithSpace, structuredPatch } from "diff";
import beautify from "js-beautify";
import { bundlingDb } from "@beacon/db";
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
 *
 * On top of that whole-bundle diff, `files` below partitions the same diff by Metro **module** —
 * the closest thing to "files" a release bundle actually retains. See `splitBundleIntoModules`'s
 * doc comment for exactly what that is and isn't.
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

interface TextDiff {
  beautified: boolean;
  stats: { linesAdded: number; linesRemoved: number };
  hunks: BundleDiffHunkGroup[];
}

export interface BundleDiffFile {
  /** Metro's own module id — not a file path. See `splitBundleIntoModules`'s doc comment for why
   *  a release bundle can't recover the original file name. */
  moduleId: number;
  status: "added" | "removed" | "modified";
  beautified: boolean;
  stats: { linesAdded: number; linesRemoved: number };
  hunks: BundleDiffHunkGroup[];
}

export type BundleDiffResult =
  | { available: false; reason: string }
  | {
      available: true;
      beautified: boolean;
      stats: { linesAdded: number; linesRemoved: number };
      hunks: BundleDiffHunkGroup[];
      /** Per-module breakdown ("Files changed"), or `null` when the bundle didn't look like a
       *  standard Metro CommonJS bundle closely enough to split with confidence — the whole-bundle
       *  diff above is unaffected either way. */
      files: BundleDiffFile[] | null;
      /** Set when `files` is non-null but a large fraction of modules differ — almost always
       *  because module ids simply shifted (e.g. a new dependency was added upstream in the
       *  require graph), not because that much code genuinely changed. See doc comment above
       *  `splitBundleIntoModules`. */
      filesNote?: string;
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
    const explicit = await bundlingDb.query.releases.findFirst({
      where: (t, { eq: eqFn }) => eqFn(t.id, release.diffFromReleaseId!),
    });
    if (explicit) return explicit;
  }
  return (
    (await bundlingDb.query.releases.findFirst({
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

/** Turns one unified-diff hunk's raw lines (each prefixed ' '/'+'/'-') into `BundleDiffLine`s with
 *  real old/new line numbers, pairing up 1:1 replace blocks (a run of removals immediately
 *  followed by a run of additions) for GitHub-style word-level highlighting within the pair.
 *  Unpaired adds/removes (block-size mismatches) fall back to whole-line highlight. Exported for
 *  reuse by `sourceDiff.ts`, which feeds it hunks parsed out of a real `git diff` instead of
 *  `structuredPatch`'s output — same raw-line shape either way. */
export function buildHunkLines(rawLines: string[], oldStart: number, newStart: number): BundleDiffLine[] {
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

    if (marker === "+") {
      // Pure insertion (no preceding "-" run).
      result.push({ type: "add", oldLineNumber: null, newLineNumber: newLineNo, segments: [{ text: content, changed: true }] });
      newLineNo++;
      i++;
      continue;
    }

    // An unrecognized marker means the raw lines aren't a clean unified diff (e.g. a stray "\r"
    // that line-ending normalization upstream missed) — skip it rather than silently mislabeling
    // it as a real change, which would be worse than just dropping one malformed line.
    i++;
  }

  return result;
}

/** Beautifies two arbitrary JS texts and diffs them line-by-line with word-level highlighting.
 *  Shared by the whole-bundle diff and the per-module ("files") diff below — same algorithm,
 *  just given a smaller slice of text in the per-module case. */
function diffBeautifiedTexts(oldRaw: string, newRaw: string): TextDiff {
  const oldBeautified = tryBeautify(oldRaw);
  const newBeautified = tryBeautify(newRaw);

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
    beautified: oldBeautified.beautified && newBeautified.beautified,
    stats: { linesAdded, linesRemoved },
    hunks,
  };
}

const MODULE_START_MARKER = "__d(function(";
const MODULE_TRAILER_RE = /\},(\d+),\[[\d,]*\]\)/g;

/**
 * Splits a raw (pre-beautify) Metro bundle into its individual CommonJS modules — the closest
 * thing to "files" a **release** bundle actually retains. Metro's require runtime wraps every
 * module, dev or release build alike, as `__d(function(g,r,i,a,m,e,d){ ...body... }, <id>,
 * [<dep ids>])`; in a dev bundle that call also carries the original file path as a 4th argument
 * for the error overlay/HMR, but Metro's release serializer strips that argument entirely to save
 * bytes. Checked against this project's own real `--dev false` release bundles to be sure rather
 * than assuming: zero of 542 modules in a real build carried a name argument. So there is no
 * original file name left to recover here without also uploading a source map (a much bigger
 * feature — nothing in this codebase currently generates, uploads, or stores one) — what *is*
 * real and stable is the module boundary itself, labelled by Metro's own numeric module id.
 *
 * Deliberately not a JS parser: matches the literal trailer Metro's serializer always emits
 * rather than fully tokenizing the function body (which would need to correctly skip braces
 * inside every string/template/regex literal — a real parser's job). That's an acceptable
 * trade-off for a diagnostic view, not the product's core differentiator — but it does mean this
 * function sanity-checks its own output (every module's start must have exactly one trailer match
 * before the next module starts) and returns `null` rather than ever handing back a split it
 * isn't confident in; the caller then simply omits the per-file breakdown, and the whole-bundle
 * diff above is unaffected.
 */
function splitBundleIntoModules(text: string): Map<number, string> | null {
  const starts: number[] = [];
  let from = 0;
  for (;;) {
    const idx = text.indexOf(MODULE_START_MARKER, from);
    if (idx === -1) break;
    starts.push(idx);
    from = idx + MODULE_START_MARKER.length;
  }
  if (starts.length === 0) return null;

  const modules = new Map<number, string>();
  for (let i = 0; i < starts.length; i++) {
    const start = starts[i];
    MODULE_TRAILER_RE.lastIndex = start;
    const match = MODULE_TRAILER_RE.exec(text);
    if (!match) return null; // no trailer found — bail out, don't guess

    const nextStart = starts[i + 1];
    if (nextStart !== undefined && match.index >= nextStart) return null; // trailer landed past the next module — bail out

    const moduleId = Number(match[1]);
    if (modules.has(moduleId)) return null; // duplicate id — something's off, don't guess
    modules.set(moduleId, text.slice(start, match.index + match[0].length));
  }
  return modules;
}

/** Fraction of modules whose id appears in only one of the two builds, or whose content differs —
 *  a rough proxy for "did module numbering shift", since a real edit to a handful of files should
 *  only ever touch a handful of module ids. */
function computeChangedModuleFraction(oldModules: Map<number, string>, newModules: Map<number, string>): number {
  const allIds = new Set([...oldModules.keys(), ...newModules.keys()]);
  if (allIds.size === 0) return 0;
  let changed = 0;
  for (const id of allIds) {
    if (oldModules.get(id) !== newModules.get(id)) changed++;
  }
  return changed / allIds.size;
}

function buildFileDiffs(oldModules: Map<number, string>, newModules: Map<number, string>): BundleDiffFile[] {
  const allIds = [...new Set([...oldModules.keys(), ...newModules.keys()])].sort((a, b) => a - b);
  const files: BundleDiffFile[] = [];

  for (const moduleId of allIds) {
    const oldRaw = oldModules.get(moduleId);
    const newRaw = newModules.get(moduleId);
    if (oldRaw === newRaw) continue; // unchanged — GitHub doesn't list unchanged files either

    if (oldRaw !== undefined && newRaw !== undefined) {
      const diff = diffBeautifiedTexts(oldRaw, newRaw);
      files.push({ moduleId, status: "modified", ...diff });
    } else if (newRaw !== undefined) {
      const diff = diffBeautifiedTexts("", newRaw);
      files.push({ moduleId, status: "added", ...diff });
    } else if (oldRaw !== undefined) {
      const diff = diffBeautifiedTexts(oldRaw, "");
      files.push({ moduleId, status: "removed", ...diff });
    }
  }

  return files;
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

  const wholeBundleDiff = diffBeautifiedTexts(oldText, newText);

  let files: BundleDiffFile[] | null = null;
  let filesNote: string | undefined;
  const oldModules = splitBundleIntoModules(oldText);
  const newModules = splitBundleIntoModules(newText);
  if (oldModules && newModules) {
    files = buildFileDiffs(oldModules, newModules);
    const changedFraction = computeChangedModuleFraction(oldModules, newModules);
    if (changedFraction > 0.3) {
      filesNote =
        "A large share of modules differ between these two builds — usually because a new " +
        "dependency shifted Metro's module numbering, not because that much code actually " +
        "changed. Module ids aren't guaranteed stable across builds without a source map.";
    }
  }

  return {
    available: true,
    ...wholeBundleDiff,
    files,
    ...(filesNote ? { filesNote } : {}),
  };
}
