"use client";

import * as React from "react";
import { ChevronDown, ChevronRight, FileCode2 } from "lucide-react";

import { api } from "@/lib/api";
import { useApiQuery } from "@/lib/use-api-query";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { DiffHunksTable } from "@/components/diff-hunks-table";

type FileStatus = "added" | "removed" | "modified";
type BundleDiffFile = NonNullable<Awaited<ReturnType<typeof api.releases.diff>>["files"]>[number];

const STATUS_BADGE: Record<FileStatus, { label: string; variant: "success" | "destructive" | "warning" }> = {
  added: { label: "Added", variant: "success" },
  removed: { label: "Removed", variant: "destructive" },
  modified: { label: "Modified", variant: "warning" },
};

function FileSection({ file, defaultOpen }: { file: BundleDiffFile; defaultOpen: boolean }) {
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
        <span className="font-mono font-medium">Module #{file.moduleId}</span>
        <Badge variant={badge.variant} className="ml-1">
          {badge.label}
        </Badge>
        <span className="flex-1" />
        <span className="font-mono text-xs text-emerald-600 dark:text-emerald-400">+{file.stats.linesAdded}</span>
        <span className="font-mono text-xs text-red-600 dark:text-red-400">-{file.stats.linesRemoved}</span>
      </button>
      {open && (
        <div className="border-t">
          <DiffHunksTable hunks={file.hunks} maxHeight="24rem" />
        </div>
      )}
    </div>
  );
}

/**
 * GitHub's "Files changed" tab, adapted to what a release bundle actually retains: Metro packs
 * every source file into one JS bundle and — in a release (`--dev false`) build — strips the
 * original file paths entirely (verified against this project's own real release bundles: zero of
 * 542 modules carried a name argument), so there's no original filename left to show without also
 * shipping a source map, which nothing here generates or uploads. What *is* real is Metro's own
 * module boundary, so each "file" below is one Metro module, labelled by its module id, with only
 * the modules that actually differ listed — same as GitHub only listing changed files.
 *
 * See `packages/server/src/lib/bundleDiff.ts`'s `splitBundleIntoModules` for exactly how the
 * split works and its honest limitations (module ids aren't guaranteed stable across builds
 * without a source map — a `filesNote` from the server surfaces when that looks likely).
 */
export function BundleFilesView({ releaseId, compareToReleaseId }: { releaseId: string; compareToReleaseId?: string }) {
  const { data, isLoading } = useApiQuery(
    () => api.releases.diff(releaseId, compareToReleaseId),
    [releaseId, compareToReleaseId],
  );

  if (isLoading) return <Skeleton className="h-64" />;
  if (!data) return null;

  if (!data.available) {
    return <p className="text-muted-foreground py-12 text-center text-sm">{data.reason}</p>;
  }

  if (!data.files) {
    return (
      <p className="text-muted-foreground py-12 text-center text-sm">
        This bundle doesn&apos;t look like a standard Metro bundle we can confidently split into files — see the
        &quot;Changes&quot; tab for the whole-bundle diff instead.
      </p>
    );
  }

  if (data.files.length === 0) {
    return (
      <p className="text-muted-foreground py-12 text-center text-sm">
        No visible differences once reformatted — the underlying bytes changed, but not the code.
      </p>
    );
  }

  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-center gap-4 text-sm">
        <span className="text-muted-foreground">
          {data.files.length} {data.files.length === 1 ? "file" : "files"} changed, compared to release{" "}
          <span className="font-mono font-medium">#{data.comparedToLabel}</span>
        </span>
      </div>
      {data.filesNote && <p className="text-muted-foreground bg-muted/30 rounded-md border p-3 text-xs">{data.filesNote}</p>}
      <div className="grid gap-3">
        {data.files.map((file, i) => (
          <FileSection key={file.moduleId} file={file} defaultOpen={data.files!.length <= 5 || i === 0} />
        ))}
      </div>
    </div>
  );
}
