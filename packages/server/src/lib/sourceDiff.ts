import { buildHunkLines, type BundleDiffHunkGroup } from "./bundleDiff.js";

/**
 * The real thing the user actually wants after seeing a bundle diff: the *original* React Native
 * source — `App.tsx`, `components/Header.tsx`, real indentation, real variable names — not
 * anything derived from the built bundle, which never contains it (Metro strips file paths from a
 * release build; see `bundleDiff.ts`'s `splitBundleIntoModules` doc comment).
 *
 * Getting real source onto a self-hosted server without it "calling home" rules out fetching a
 * diff live from a hosted git provider's API (that would mean Beacon storing a token to your git
 * host and reaching out to it on every page load — a real regression against "self-hosted, nothing
 * calls home"). Instead, `beacon deploy` computes a real `git diff` **locally**, in the checkout
 * it's already run from, at the moment of deploy — the exact same source tree the bundle was just
 * built from — and uploads the resulting unified diff text alongside the bundle
 * (`packages/cli/src/commands/deploy.ts`). Captured with full-file context (not just a few lines
 * around each change, the way `bundleDiff.ts`'s whole-bundle/module diffs work), so each changed
 * file comes through as its complete, scrollable content with the real edit highlighted in
 * place — real feedback on an earlier cut of this feature was that a windowed snippet wasn't
 * enough to tell "does the rest of the file still make sense" without seeing all of it. This
 * module just parses that stored text back into the same hunk/line/segment shape `bundleDiff.ts`
 * already renders, so the dashboard's "Source" tab and "Changes"/"Files" tabs share one rendering
 * component.
 *
 * Deliberately no beautify step here, unlike `bundleDiff.ts`: this is already real, human-authored
 * source — running a JS beautifier over genuine TSX would be pointless at best and could mangle
 * syntax `js-beautify` (a JS-only tool) wasn't built to understand at worst.
 *
 * Honest limitation, by construction: this only exists when `beacon deploy` ran inside a real git
 * checkout AND the previous release's commit was still available locally to diff against (a
 * shallow CI clone commonly won't have it) — see `commitSha`/`sourcePatch` on the `releases` table
 * in `packages/db/src/schema.ts`. When either is missing, `computeSourceDiff` says so plainly
 * rather than showing nothing with no explanation.
 */

export interface SourceDiffFile {
  oldPath: string | null;
  newPath: string | null;
  status: "added" | "removed" | "modified" | "renamed";
  binary: boolean;
  stats: { linesAdded: number; linesRemoved: number };
  hunks: BundleDiffHunkGroup[];
}

export type SourceDiffResult =
  | { available: false; reason: string }
  | { available: true; commitSha: string; files: SourceDiffFile[] };

const DIFF_GIT_HEADER_RE = /^diff --git a\/(.+) b\/(.+)$/gm;
const HUNK_HEADER_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@.*$/gm;

function parseFileBlock(block: string, guessedOldPath: string, guessedNewPath: string): SourceDiffFile {
  let status: SourceDiffFile["status"] = "modified";
  if (/^new file mode/m.test(block)) status = "added";
  else if (/^deleted file mode/m.test(block)) status = "removed";
  else if (/^rename from /m.test(block)) status = "renamed";

  const binary = /^Binary files .+ differ$/m.test(block);

  const hunkStarts: { index: number; headerLength: number; oldStart: number; oldLines: number; newStart: number; newLines: number }[] = [];
  HUNK_HEADER_RE.lastIndex = 0;
  let hm: RegExpExecArray | null;
  while ((hm = HUNK_HEADER_RE.exec(block))) {
    hunkStarts.push({
      index: hm.index,
      headerLength: hm[0].length,
      oldStart: Number(hm[1]),
      oldLines: hm[2] !== undefined ? Number(hm[2]) : 1, // `@@ -N +...` (no ",count") means one line, per unified-diff convention
      newStart: Number(hm[3]),
      newLines: hm[4] !== undefined ? Number(hm[4]) : 1,
    });
  }

  let linesAdded = 0;
  let linesRemoved = 0;
  const hunks: BundleDiffHunkGroup[] = hunkStarts.map((hunk, i) => {
    const bodyStart = hunk.index + hunk.headerLength;
    const bodyEnd = i + 1 < hunkStarts.length ? hunkStarts[i + 1].index : block.length;
    // Drop only a trailing empty artifact from the final split, not a legitimate blank context
    // line (which is the single-character " " marker, never an empty string).
    const rawLines = block.slice(bodyStart, bodyEnd).split("\n").filter((line) => line.length > 0);
    for (const line of rawLines) {
      if (line[0] === "+") linesAdded++;
      else if (line[0] === "-") linesRemoved++;
    }
    return {
      oldStart: hunk.oldStart,
      oldLines: hunk.oldLines,
      newStart: hunk.newStart,
      newLines: hunk.newLines,
      lines: buildHunkLines(rawLines, hunk.oldStart, hunk.newStart),
    };
  });

  return {
    oldPath: status === "added" ? null : guessedOldPath,
    newPath: status === "removed" ? null : guessedNewPath,
    status,
    binary,
    stats: { linesAdded, linesRemoved },
    hunks,
  };
}

/**
 * Parses a real, multi-file `git diff` unified-diff text (exactly what `git diff a..b` prints)
 * into per-file hunks. Deliberately not a general-purpose patch parser — just enough of git's own
 * output format (`diff --git a/X b/Y` file boundaries, `new file mode`/`deleted file
 * mode`/`rename from` status markers, `@@ -a,b +c,d @@` hunk headers) to render what `beacon
 * deploy` actually produces, since that's the only producer of this text.
 */
export function parseGitUnifiedDiff(patch: string): SourceDiffFile[] {
  // Normalize line endings before anything else: the multipart form body `beacon deploy` uploads
  // this in can turn a plain "\n" into "\r\n" in transit, and every regex/split below assumes a
  // bare "\n" — a stray leading "\r" would otherwise get misread as its own phantom line.
  const normalized = patch.replace(/\r\n?/g, "\n");

  const starts: { index: number; oldPath: string; newPath: string }[] = [];
  DIFF_GIT_HEADER_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = DIFF_GIT_HEADER_RE.exec(normalized))) {
    starts.push({ index: m.index, oldPath: m[1], newPath: m[2] });
  }

  return starts.map((start, i) => {
    const end = i + 1 < starts.length ? starts[i + 1].index : normalized.length;
    return parseFileBlock(normalized.slice(start.index, end), start.oldPath, start.newPath);
  });
}

export function computeSourceDiff(release: { commitSha: string | null; sourcePatch: string | null }): SourceDiffResult {
  if (!release.commitSha) {
    return {
      available: false,
      reason:
        "This release wasn't deployed from a git checkout with a known commit — `beacon deploy` " +
        "captures this automatically when run inside a git repository.",
    };
  }
  if (!release.sourcePatch) {
    return {
      available: false,
      reason:
        "No source diff was captured for this release. `beacon deploy` looks back through this " +
        "channel's recent history for the most recent commit it can still diff against locally — " +
        "this means none of those were available (common with a shallow CI clone: try fetching " +
        "more history) or the local change was too large to attach.",
    };
  }
  return { available: true, commitSha: release.commitSha, files: parseGitUnifiedDiff(release.sourcePatch) };
}
