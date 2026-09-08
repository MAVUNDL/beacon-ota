"use client";

import * as React from "react";
import { FileCode2, FileWarning } from "lucide-react";

import { api } from "@/lib/api";
import { useApiQuery } from "@/lib/use-api-query";
import { formatBytes } from "@/lib/utils";
import { Skeleton } from "@/components/ui/skeleton";

type ProjectFileEntry = { path: string; size: number; binary: boolean };

/**
 * The whole project, browsable — GitHub's "Code" tab, not its diff view. Genuinely different from
 * "Source": that shows what changed between two releases; this shows everything at this release's
 * commit, changed or not. Captured the same way (a real local `git` read by `beacon deploy` at
 * deploy time — see `packages/cli/src/commands/deploy.ts`'s `computeProjectFilesSnapshot` and
 * `packages/server/src/routes/releases.ts`'s `projectFilesStorageKey`), so the same honest
 * limitation applies: only available when deploy ran inside a git checkout.
 */
export function ProjectFilesView({ releaseId }: { releaseId: string }) {
  const [selectedPath, setSelectedPath] = React.useState<string | null>(null);
  const { data, isLoading } = useApiQuery(() => api.releases.projectFiles(releaseId), [releaseId]);

  if (isLoading) return <Skeleton className="h-64" />;
  if (!data) return null;

  if (!data.available) {
    return <p className="text-muted-foreground py-12 text-center text-sm">{data.reason}</p>;
  }

  const files = data.files ?? [];
  const selected = files.find((f) => f.path === selectedPath) ?? null;

  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-center gap-4 text-sm">
        <span className="text-muted-foreground">
          {files.length} {files.length === 1 ? "file" : "files"}
        </span>
        <span className="text-muted-foreground font-mono text-xs">commit {data.commitSha!.slice(0, 7)}</span>
      </div>

      <div className="flex flex-col gap-3 md:flex-row">
        <div className="scrollbar-visible max-h-[36rem] w-full shrink-0 overflow-auto rounded-md border md:w-72">
          {files.map((file) => (
            <FileRow key={file.path} file={file} selected={file.path === selectedPath} onSelect={() => setSelectedPath(file.path)} />
          ))}
        </div>

        <div className="min-w-0 flex-1">
          {selected ? (
            <FileContent releaseId={releaseId} file={selected} />
          ) : (
            <div className="text-muted-foreground flex h-64 items-center justify-center rounded-md border text-sm">
              Select a file to view its contents
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function FileRow({ file, selected, onSelect }: { file: ProjectFileEntry; selected: boolean; onSelect: () => void }) {
  const Icon = file.binary ? FileWarning : FileCode2;
  return (
    <button
      type="button"
      onClick={onSelect}
      className={`flex w-full items-center gap-2 border-b px-3 py-1.5 text-left text-xs last:border-b-0 ${
        selected ? "bg-primary/10" : "hover:bg-muted/40"
      }`}
    >
      <Icon className="text-muted-foreground size-3.5 shrink-0" />
      <span className="min-w-0 flex-1 truncate font-mono">{file.path}</span>
      <span className="text-muted-foreground shrink-0 font-mono">{formatBytes(file.size)}</span>
    </button>
  );
}

function FileContent({ releaseId, file }: { releaseId: string; file: ProjectFileEntry }) {
  const { data, isLoading } = useApiQuery(
    () => (file.binary ? Promise.resolve(null) : api.releases.projectFileContent(releaseId, file.path)),
    [releaseId, file.path, file.binary],
  );

  if (file.binary) {
    return (
      <div className="text-muted-foreground flex h-64 items-center justify-center rounded-md border text-sm">
        Binary file — no text content to show ({formatBytes(file.size)})
      </div>
    );
  }

  if (isLoading) return <Skeleton className="h-64" />;
  if (!data) return null;

  const lines = data.content.split("\n");
  // A trailing newline produces one extra empty element from split() — drop it so the line count
  // matches what an editor would show, not one past the end.
  if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();

  return (
    <div className="grid gap-1">
      <p className="text-muted-foreground truncate font-mono text-xs">{file.path}</p>
      <div className="scrollbar-visible max-h-[36rem] overflow-auto rounded-md border">
        <table className="w-full border-collapse font-mono text-xs leading-relaxed">
          <tbody>
            {lines.map((line, i) => (
              <tr key={i}>
                <td className="text-muted-foreground/50 w-12 min-w-12 border-r px-2 text-right align-top select-none">{i + 1}</td>
                <td className="px-3 py-0 align-top whitespace-pre-wrap break-all">{line}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-muted-foreground text-right text-[11px]">{lines.length.toLocaleString()} lines total</p>
    </div>
  );
}
