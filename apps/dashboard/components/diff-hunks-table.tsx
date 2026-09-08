"use client";

import * as React from "react";

import type { DiffHunkDto } from "@/lib/api";

export type DiffSegment = { text: string; changed: boolean };
export type DiffLine = DiffHunkDto["lines"][number];
export type DiffHunk = DiffHunkDto;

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
 * The GitHub-style hunk table itself — line-number gutter, +/- marker, full-row backgrounds, `@@`
 * hunk headers, `⋯` separators between non-adjacent hunks, word-level highlight within changed
 * lines. Shared between the whole-bundle "Changes" tab (`bundle-diff-view.tsx`) and the per-file
 * "Files" tab (`bundle-files-view.tsx`) — same rendering, just a different slice of hunks.
 */
export function DiffHunksTable({ hunks, maxHeight = "36rem" }: { hunks: DiffHunk[]; maxHeight?: string }) {
  const totalLines = hunks.reduce((sum, hunk) => sum + hunk.lines.length, 0);

  return (
    <div>
      <div className="scrollbar-visible overflow-auto rounded-t-md border" style={{ maxHeight }}>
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
      {/* Explicit, always-visible proof this is the whole diff, not a truncated preview — the
          scroll box above it can otherwise look like it simply stopped rather than continues. */}
      <div className="text-muted-foreground border-x border-b rounded-b-md px-3 py-1 text-right text-[11px]">
        {totalLines.toLocaleString()} {totalLines === 1 ? "line" : "lines"} total
        {hunks.length > 1 ? ` across ${hunks.length} hunks` : ""} — scroll within the box to see all of it
      </div>
    </div>
  );
}
