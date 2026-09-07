"use client";

import { useParams } from "next/navigation";

import { api } from "@/lib/api";
import { useApiQuery } from "@/lib/use-api-query";
import { useBreadcrumbs } from "@/lib/breadcrumb-context";
import { NewReleaseDialog } from "@/components/new-release-dialog";
import { ReleaseTable } from "@/components/release-table";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";

export default function ChannelPage() {
  const { appId, channelId } = useParams<{ appId: string; channelId: string }>();

  const { data: appData } = useApiQuery(() => api.apps.get(appId), [appId]);
  const { data: channelsData } = useApiQuery(() => api.apps.channels.list(appId), [appId]);
  const { data: releasesData, isLoading, refetch } = useApiQuery(
    () => api.channels.releases.list(channelId, 100),
    [channelId],
  );

  const channel = channelsData?.channels.find((c) => c.id === channelId);
  const app = appData?.app;

  useBreadcrumbs([
    { label: "Dashboard", href: "/" },
    { label: app?.name ?? "…", href: app ? `/apps/${app.id}` : undefined },
    { label: channel ? `${channel.name} channel` : "…" },
  ]);

  return (
    <div className="grid gap-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight capitalize">{channel?.name ?? "…"}</h1>
          <p className="text-muted-foreground text-sm">Releases shipped to this channel, most recent first.</p>
        </div>
        <NewReleaseDialog channelId={channelId} onCreated={refetch} />
      </div>

      {isLoading && <Skeleton className="h-72" />}

      {!isLoading && (
        <Card className="py-0">
          <CardContent className="px-0">
            <ReleaseTable
              appId={appId}
              channelId={channelId}
              releases={releasesData?.releases ?? []}
              onChanged={refetch}
            />
          </CardContent>
        </Card>
      )}
    </div>
  );
}
