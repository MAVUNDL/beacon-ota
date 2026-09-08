"use client";

import * as React from "react";

import { api } from "@/lib/api";
import { useApiQuery } from "@/lib/use-api-query";
import { Skeleton } from "@/components/ui/skeleton";

type DiffSegment = { text: string; changed: boolean };
type DiffLine = {
  type: "add" | "remove" | "context";
  oldLineNumber: number | null;
  newLineNumber: number | null;
  segments: DiffSegment[];
};
type DiffHunk = { oldStart: number; oldLines: number; newStart: number; newLines: number; lines: DiffLine[] };

function rowClasses(type: DiffLine["type"]): string {
  if (type === "add") return "bg-emerald-500/10";
  if (type === "remove") return "bg-red-500/10";
  return "";
}

function gutterClasses(type: DiffLine["type"]): string {
  if (type === "add") return "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400";
  if (type === "remove") return "bg-red-500/15 text-red-700 dark:text-red-400";
  return "text-muted-foreground/50";
}

function DiffRow({ line, rowKey }: { line: DiffLine; rowKey: number }) {
  const marker = line.type === "add" ? "+" : line.type === "remove" ? "-" : " ";
  return (
    <tr key={rowKey} className={rowClasses(line.type)}>
      <td className={`w-12 min-w-12 border-r px-2 text-right align-top select-none ${gutterClasses(line.type)}`}>
        {line.oldLineNumber ?? ""}
      </td>
      <td className={`w-12 min-w-12 border-r px-2 text-right align-top select-none ${gutterClasses(line.type)}`}>
        {line.newLineNumber ?? ""}
      </td>
      <td className={`w-5 min-w-5 border-r px-1 text-center align-top select-none ${gutterClasses(line.type)}`}>{marker}</td>
      <td className="px-3 py-0 align-top whitespace-pre-wrap break-all">
        {line.segments.map((seg, i) => {
          if (!seg.changed) return <React.Fragment key={i}>{seg.text}</React.Fragment>;
          const highlight =
            line.type === "add"
              ? "rounded bg-emerald-500/40 dark:bg-emerald-400/30"
              : "rounded bg-red-500/40 dark:bg-red-400/30";
          return (
            <span key={i} className={highlight}>
              {seg.text}
            </span>
          );
        })}
      </td>
    </tr>
  );
}

/**
 * "What exactly did we change" — a real GitHub-style text diff of a release's bundle against the
 * one it's compared to (see `packages/server/src/lib/bundleDiff.ts`), genuinely different from the
 * compressed binary patch (`diffUrl`) a device downloads: that answers "how many bytes"; this
 * answers "what code". The server beautifies both bundles before diffing (a real `--dev false`
 * Metro bundle is minified onto one or a handful of unindented lines — diffing that raw text reads
 * as gibberish even when technically precise), then diffs line-by-line with real line numbers and
 * a few lines of surrounding context per hunk, highlighting the exact changed words within each
 * changed line — the same "line hunks + word highlight" combination GitHub's own diff view uses.
 */
export function BundleDiffView({ releaseId }: { releaseId: string }) {
  const { data, isLoading } = useApiQuery(() => api.releases.diff(releaseId), [releaseId]);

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
        <div className="max-h-[36rem] overflow-auto rounded-md border">
          <table className="w-full border-collapse font-mono text-xs leading-relaxed">
            <tbody>
              {hunks.map((hunk, hi) => (
                <React.Fragment key={hi}>
                  {hi > 0 && (
                    <tr>
                      <td colSpan={4} className="bg-muted/50 text-muted-foreground border-y px-3 py-1 select-none">
                        ⋯
                      </td>
                    </tr>
                  )}
                  <tr>
                    <td colSpan={4} className="bg-muted/30 text-muted-foreground border-y px-3 py-1 select-none">
                      @@ -{hunk.oldStart},{hunk.oldLines} +{hunk.newStart},{hunk.newLines} @@
                    </td>
                  </tr>
                  {hunk.lines.map((line, li) => (
                    <DiffRow key={li} line={line} rowKey={li} />
                  ))}
                </React.Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
