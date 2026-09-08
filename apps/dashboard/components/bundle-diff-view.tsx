"use client";

import * as React from "react";

import { api } from "@/lib/api";
import { useApiQuery } from "@/lib/use-api-query";
import { Skeleton } from "@/components/ui/skeleton";

const MAX_CONTEXT_CHARS = 400;

/**
 * Long unchanged runs (a real minified bundle can be almost entirely "context" around one small
 * real change — see the SDK README's live example: two ~1 MB Metro bundles, one banner color and
 * one string literal changed, everything else unchanged) are collapsed with a count, the same way
 * `beacon releases diff`'s terminal output does — showing all ~900,000 unchanged characters inline
 * would make the page unusable, not more informative.
 */
function renderContext(value: string, key: number): React.ReactNode {
  if (value.length <= MAX_CONTEXT_CHARS) return value;
  const half = Math.floor(MAX_CONTEXT_CHARS / 2);
  return (
    <React.Fragment key={key}>
      {value.slice(0, half)}
      <span className="text-muted-foreground/70 not-italic">
        {" "}
        …[{(value.length - MAX_CONTEXT_CHARS).toLocaleString()} chars unchanged]…{" "}
      </span>
      {value.slice(-half)}
    </React.Fragment>
  );
}

/**
 * "What exactly did we change" — a real text diff of a release's bundle against the one it's
 * compared to (see `packages/server/src/lib/bundleDiff.ts`), genuinely different from the
 * compressed binary patch (`diffUrl`) a device downloads: that answers "how many bytes"; this
 * answers "what code". Word-level, not line-level — a real `--dev false` Metro bundle is minified
 * into very few, very long lines, so line diffing would just say "the whole file changed".
 */
export function BundleDiffView({ releaseId }: { releaseId: string }) {
  const { data, isLoading } = useApiQuery(() => api.releases.diff(releaseId), [releaseId]);

  if (isLoading) return <Skeleton className="h-64" />;
  if (!data) return null;

  if (!data.available) {
    return <p className="text-muted-foreground py-12 text-center text-sm">{data.reason}</p>;
  }

  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-center gap-4 text-sm">
        <span className="text-muted-foreground">
          Compared to release <span className="font-mono font-medium">#{data.comparedToLabel}</span>
        </span>
        <span className="font-mono text-emerald-600 dark:text-emerald-400">+{data.stats!.charsAdded.toLocaleString()}</span>
        <span className="font-mono text-red-600 dark:text-red-400">-{data.stats!.charsRemoved.toLocaleString()}</span>
        <span className="text-muted-foreground text-xs">characters</span>
      </div>
      <pre className="bg-muted/30 max-h-[36rem] overflow-auto rounded-md border p-4 font-mono text-xs leading-relaxed break-all whitespace-pre-wrap">
        {data.hunks!.map((hunk, i) => {
          if (hunk.type === "add") {
            return (
              <span key={i} className="rounded bg-emerald-500/20 text-emerald-800 dark:text-emerald-300">
                {hunk.value}
              </span>
            );
          }
          if (hunk.type === "remove") {
            return (
              <span key={i} className="rounded bg-red-500/20 text-red-800 line-through dark:text-red-300">
                {hunk.value}
              </span>
            );
          }
          return (
            <span key={i} className="text-muted-foreground italic">
              {renderContext(hunk.value, i)}
            </span>
          );
        })}
      </pre>
    </div>
  );
}
