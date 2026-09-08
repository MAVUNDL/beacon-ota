import { diffWordsWithSpace } from "diff";
import { db } from "@beacon/db";
import { storage } from "./storage.js";

/**
 * A human-readable text diff between two release bundles, for the dashboard's "Changes" tab —
 * genuinely different from the existing `diffUrl` (`@beacon/core`'s `createBundleDiff`), which is
 * a compressed COPY/INSERT *binary* patch meant for a device to reconstruct bytes, not for a
 * person to read. Nothing before this let anyone actually see what changed between two releases;
 * `diffUrl` answers "how many bytes does a device need to download", not "what code changed".
 *
 * Word-level, not line-level: a real Metro release bundle (`--dev false`) is minified and often
 * collapses to one or a handful of very long lines, so a line-based diff would just say "the
 * whole file changed" for almost any real edit. `diffWordsWithSpace` (from the `diff` package —
 * a small, well-established pure-JS library; this is a diagnostic/inspection tool, not the
 * product's core differentiator the way the binary patch codec is, so reaching for a trusted
 * dependency here rather than writing a Myers-diff implementation from scratch is the right
 * tradeoff) highlights the actual changed tokens regardless of how the bundle is laid out on disk.
 *
 * Honest limitation: minification itself can amplify how large a diff *looks* even for a small
 * source change, if the minifier reassigns short variable names differently between builds. This
 * still answers "what bytes changed and where", which is what was asked for; it does not
 * reconstruct the pre-minification source diff, which no build artifact here retains.
 */

const MAX_DIFFABLE_BYTES = 2 * 1024 * 1024; // keeps word-diffing responsive; see doc comment above

export interface BundleDiffHunk {
  type: "add" | "remove" | "context";
  value: string;
}

export type BundleDiffResult =
  | { available: false; reason: string }
  | {
      available: true;
      stats: { charsAdded: number; charsRemoved: number };
      hunks: BundleDiffHunk[];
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

  const changes = diffWordsWithSpace(oldText, newText);
  let charsAdded = 0;
  let charsRemoved = 0;
  const hunks: BundleDiffHunk[] = changes.map((change) => {
    if (change.added) charsAdded += change.value.length;
    if (change.removed) charsRemoved += change.value.length;
    return { type: change.added ? "add" : change.removed ? "remove" : "context", value: change.value };
  });

  return { available: true, stats: { charsAdded, charsRemoved }, hunks };
}
