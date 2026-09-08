"use client";

import { api } from "@/lib/api";
import { useApiQuery } from "@/lib/use-api-query";
import { Skeleton } from "@/components/ui/skeleton";
import { DiffHunksTable } from "@/components/diff-hunks-table";

/**
 * "What exactly did we change" — a real GitHub-style text diff of a release's bundle against the
 * one it's compared to (see `packages/server/src/lib/bundleDiff.ts`), genuinely different from the
 * compressed binary patch (`diffUrl`) a device downloads: that answers "how many bytes"; this
 * answers "what code". The server beautifies both bundles before diffing (a real `--dev false`
 * Metro bundle is minified onto one or a handful of unindented lines — diffing that raw text reads
 * as gibberish even when technically precise), then diffs line-by-line with real line numbers and
 * a few lines of surrounding context per hunk, highlighting the exact changed words within each
 * changed line — the same "line hunks + word highlight" combination GitHub's own diff view uses.
 *
 * This tab shows the whole bundle as one diff. For the same change broken down by file, see the
 * "Files" tab (`bundle-files-view.tsx`). `compareToReleaseId` (from `CompareToSelector` on the
 * release detail page) overrides the server's own auto-picked comparison release.
 */
export function BundleDiffView({ releaseId, compareToReleaseId }: { releaseId: string; compareToReleaseId?: string }) {
  const { data, isLoading } = useApiQuery(
    () => api.releases.diff(releaseId, compareToReleaseId),
    [releaseId, compareToReleaseId],
  );

  if (isLoading) return <Skeleton className="h-64" />;
  if (!data) return null;

  if (!data.available) {
    return <p className="text-muted-foreground py-12 text-center text-sm">{data.reason}</p>;
  }

  const hunks = data.hunks ?? [];

  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-center gap-4 text-sm">
        <span className="text-muted-foreground">
          Compared to release <span className="font-mono font-medium">#{data.comparedToLabel}</span>
        </span>
        <span className="font-mono text-emerald-600 dark:text-emerald-400">+{data.stats!.linesAdded.toLocaleString()}</span>
        <span className="font-mono text-red-600 dark:text-red-400">-{data.stats!.linesRemoved.toLocaleString()}</span>
        <span className="text-muted-foreground text-xs">lines</span>
        {!data.beautified && (
          <span className="text-muted-foreground text-xs">(shown as-is — could not be reformatted for display)</span>
        )}
      </div>

      {hunks.length === 0 ? (
        <p className="text-muted-foreground py-12 text-center text-sm">
          No visible differences once reformatted — the underlying bytes changed, but not the code.
        </p>
      ) : (
        <DiffHunksTable hunks={hunks} />
      )}
    </div>
  );
}
