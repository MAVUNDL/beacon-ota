"use client";

import { api } from "@/lib/api";
import { useApiQuery } from "@/lib/use-api-query";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

/**
 * Lets "Changes"/"Files" diff against ANY release of this app — any channel, not just the one the
 * server would auto-pick (the immediately preceding release). Useful for things auto-pick can't
 * answer, like "what's different between what's in staging right now and what's live in
 * production". Doesn't affect the "Source" tab: that diff comes from a `sourcePatch` computed
 * once at deploy time between two specific commits, not recomputed on demand — see
 * `packages/server/src/lib/sourceDiff.ts`'s doc comment for why.
 */
export function CompareToSelector({
  appId,
  currentReleaseId,
  value,
  onChange,
}: {
  appId: string;
  currentReleaseId: string;
  value: string | null;
  onChange: (releaseId: string | null) => void;
}) {
  const { data } = useApiQuery(() => api.apps.allReleases(appId), [appId]);
  const releases = (data?.releases ?? []).filter((r) => r.id !== currentReleaseId);

  return (
    <div className="flex items-center gap-2 text-sm">
      <span className="text-muted-foreground">Compare to</span>
      <Select value={value ?? "auto"} onValueChange={(v) => onChange(v === "auto" ? null : v)}>
        <SelectTrigger className="h-8 w-[240px]">
          <SelectValue placeholder="Automatic (previous release)" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="auto">Automatic (previous release)</SelectItem>
          {releases.map((r) => (
            <SelectItem key={r.id} value={r.id}>
              #{r.label} · {r.channelName ?? "—"}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}
