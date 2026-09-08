"use client";

import * as React from "react";
import { ArrowRight, ChevronDown, ChevronRight, FileCode2 } from "lucide-react";

import { api } from "@/lib/api";
import { useApiQuery } from "@/lib/use-api-query";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { DiffHunksTable } from "@/components/diff-hunks-table";

type FileStatus = "added" | "removed" | "modified" | "renamed";
type SourceDiffFile = NonNullable<Awaited<ReturnType<typeof api.releases.sourceDiff>>["files"]>[number];

const STATUS_BADGE: Record<FileStatus, { label: string; variant: "success" | "destructive" | "warning" | "default" }> = {
  added: { label: "Added", variant: "success" },
  removed: { label: "Removed", variant: "destructive" },
  modified: { label: "Modified", variant: "warning" },
  renamed: { label: "Renamed", variant: "default" },
};

function FilePath({ file }: { file: SourceDiffFile }) {
  if (file.status === "renamed") {
    return (
      <span className="flex items-center gap-1.5 font-mono font-medium">
        <span className="text-muted-foreground">{file.oldPath}</span>
        <ArrowRight className="text-muted-foreground size-3.5 shrink-0" />
        {file.newPath}
      </span>
    );
  }
  return <span className="font-mono font-medium">{file.newPath ?? file.oldPath}</span>;
}

function FileSection({ file, defaultOpen }: { file: SourceDiffFile; defaultOpen: boolean }) {
  const [open, setOpen] = React.useState(defaultOpen);
  const badge = STATUS_BADGE[file.status];

  return (
    <div className="overflow-hidden rounded-md border">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="bg-muted/30 hover:bg-muted/50 flex w-full items-center gap-2 px-3 py-2 text-left text-sm"
      >
        {open ? <ChevronDown className="text-muted-foreground size-4 shrink-0" /> : <ChevronRight className="text-muted-foreground size-4 shrink-0" />}
        <FileCode2 className="text-muted-foreground size-4 shrink-0" />
        <FilePath file={file} />
        <Badge variant={badge.variant} className="ml-1">
          {badge.label}
        </Badge>
        <span className="flex-1" />
        <span className="font-mono text-xs text-emerald-600 dark:text-emerald-400">+{file.stats.linesAdded}</span>
        <span className="font-mono text-xs text-red-600 dark:text-red-400">-{file.stats.linesRemoved}</span>
      </button>
      {open && (
        <div className="border-t">
          {file.binary ? (
            <p className="text-muted-foreground p-4 text-center text-sm">Binary file, no text diff to show.</p>
          ) : (
            <DiffHunksTable hunks={file.hunks} maxHeight="28rem" />
          )}
        </div>
      )}
    </div>
  );
}

/**
 * The actual React Native source — `App.tsx`, `components/*.tsx`, real file paths, real
 * indentation, real variable names — as opposed to "Changes"/"Files", which both diff the built
 * bundle (Metro strips original file paths from a release build, so those tabs label things by
 * module id, not path). This tab shows a real `git diff`, captured by `beacon deploy` in the
 * checkout it ran from at the moment of deploy, and uploaded alongside the bundle — never
 * reconstructed or guessed at server-side, since the server never sees source. See
 * packages/server/src/lib/sourceDiff.ts for the full rationale, including why this is a local git
 * diff rather than a live call to a hosted git provider's API (keeping a self-hosted server from
 * needing to store a token to your git host or reach out to it on every page load).
 */
export function SourceDiffView({ releaseId }: { releaseId: string }) {
  const { data, isLoading } = useApiQuery(() => api.releases.sourceDiff(releaseId), [releaseId]);

  if (isLoading) return <Skeleton className="h-64" />;
  if (!data) return null;

  if (!data.available) {
    return <p className="text-muted-foreground py-12 text-center text-sm">{data.reason}</p>;
  }

  const files = data.files ?? [];

  if (files.length === 0) {
    return <p className="text-muted-foreground py-12 text-center text-sm">No files changed between these two commits.</p>;
  }

  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-center gap-4 text-sm">
        <span className="text-muted-foreground">
          {files.length} {files.length === 1 ? "file" : "files"} changed
          {data.comparedToLabel != null && (
            <>
              {" "}
              vs release <span className="font-mono font-medium">#{data.comparedToLabel}</span>
            </>
          )}
        </span>
        <span className="text-muted-foreground font-mono text-xs">commit {data.commitSha!.slice(0, 7)}</span>
      </div>
      <div className="grid gap-3">
        {files.map((file, i) => (
          <FileSection key={`${file.oldPath ?? ""}->${file.newPath ?? ""}`} file={file} defaultOpen={files.length <= 5 || i === 0} />
        ))}
      </div>
    </div>
  );
}
