"use client";

import Image from "next/image";
import { ExternalLink, GitCommitHorizontal } from "lucide-react";

import { api } from "@/lib/api";
import { useApiQuery } from "@/lib/use-api-query";
import { formatDateTime } from "@/lib/utils";
import { Card, CardContent } from "@/components/ui/card";

/**
 * Real commit detail fetched live from GitHub (Settings > Integrations > GitHub connected + this
 * release's app linked to a repo) — the actual GitHub identity of who committed it, the full
 * commit message, and a real link back to GitHub. Sits alongside `SourceDiffView`, which shows
 * what changed from a local `git diff` captured at deploy time; this shows who committed it and
 * where, straight from the hosted provider. Silently renders nothing when unavailable (no GitHub connected, app not
 * linked, or the commit no longer exists upstream) — `SourceDiffView`'s own local diff already
 * covers the "what changed" case regardless, so this is additive, never load-bearing.
 */
export function CommitInfo({ releaseId }: { releaseId: string }) {
  const { data, isLoading } = useApiQuery(() => api.releases.commit(releaseId), [releaseId]);

  if (isLoading || !data?.available) return null;

  const { commit, repoFullName } = data;

  return (
    <Card className="mb-4">
      <CardContent className="flex items-start gap-3 py-4">
        {commit.authorAvatarUrl ? (
          <Image src={commit.authorAvatarUrl} alt={commit.authorLogin ?? commit.authorName} width={36} height={36} className="rounded-full" unoptimized />
        ) : (
          <div className="bg-muted flex size-9 items-center justify-center rounded-full">
            <GitCommitHorizontal className="text-muted-foreground size-4" />
          </div>
        )}
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium">{commit.message.split("\n")[0]}</p>
          <p className="text-muted-foreground mt-0.5 text-xs">
            {commit.authorLogin ?? commit.authorName} committed to{" "}
            <span className="font-mono">{repoFullName}</span> · {formatDateTime(commit.committedAt)}
          </p>
        </div>
        <a
          href={commit.htmlUrl}
          target="_blank"
          rel="noreferrer"
          className="text-muted-foreground hover:text-foreground flex items-center gap-1 text-xs whitespace-nowrap"
        >
          <span className="font-mono">{commit.sha.slice(0, 7)}</span>
          <ExternalLink className="size-3.5" />
        </a>
      </CardContent>
    </Card>
  );
}
