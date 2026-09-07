"use client";

import * as React from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { ArrowRight, GitBranch, Rocket, Smartphone } from "lucide-react";

import { api } from "@/lib/api";
import { useApiQuery } from "@/lib/use-api-query";
import { useBreadcrumbs } from "@/lib/breadcrumb-context";
import { formatRelativeDate } from "@/lib/utils";
import { NewChannelDialog } from "@/components/new-channel-dialog";
import { ReleaseStatusBadge } from "@/components/release-status-badge";
import { StatTile } from "@/components/stat-tile";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

function ChannelSummary({ channelId, appId }: { channelId: string; appId: string }) {
  const { data, isLoading } = useApiQuery(() => api.channels.releases.list(channelId, 5), [channelId]);
  const releases = data?.releases ?? [];
  const latest = releases[0];

  if (isLoading) return <Skeleton className="h-40" />;

  if (!latest) {
    return (
      <Card>
        <CardContent className="text-muted-foreground flex flex-col items-center gap-2 py-12 text-center text-sm">
          <p>No releases on this channel yet.</p>
          <Button asChild variant="outline" size="sm">
            <Link href={`/apps/${appId}/channels/${channelId}`}>
              Ship the first release <ArrowRight />
            </Link>
          </Button>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card>
      <CardContent className="grid gap-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="text-muted-foreground text-xs">Latest release</p>
            <div className="mt-1 flex items-center gap-2">
              <span className="font-mono text-sm font-semibold">#{latest.label}</span>
              <ReleaseStatusBadge status={latest.status} />
              {latest.isMandatory && <Badge variant="warning">Mandatory</Badge>}
            </div>
          </div>
          <Button asChild size="sm" variant="outline">
            <Link href={`/apps/${appId}/channels/${channelId}`}>
              View all releases <ArrowRight />
            </Link>
          </Button>
        </div>
        <div>
          <div className="mb-1.5 flex items-center justify-between text-xs">
            <span className="text-muted-foreground">Rollout</span>
            <span className="font-medium tabular-nums">{latest.rolloutPercentage}%</span>
          </div>
          <Progress value={latest.rolloutPercentage} />
        </div>
        <div className="text-muted-foreground flex flex-wrap gap-x-6 gap-y-1 text-xs">
          <span>Targets {latest.targetAppVersion}</span>
          <span>Shipped {formatRelativeDate(latest.createdAt)}</span>
          {releases.length > 1 && <span>{releases.length} recent releases</span>}
        </div>
        {latest.description && <p className="text-muted-foreground text-sm">{latest.description}</p>}
      </CardContent>
    </Card>
  );
}

export default function AppOverviewPage() {
  const { appId } = useParams<{ appId: string }>();

  const { data: appData } = useApiQuery(() => api.apps.get(appId), [appId]);
  const { data: channelsData, isLoading: isLoadingChannels, refetch: refetchChannels } = useApiQuery(
    () => api.apps.channels.list(appId),
    [appId],
  );
  const { data: devicesData } = useApiQuery(() => api.apps.devices.list(appId, 200), [appId]);

  const app = appData?.app;
  const channels = channelsData?.channels ?? [];
  const [activeChannel, setActiveChannel] = React.useState<string | undefined>(undefined);

  React.useEffect(() => {
    if (!activeChannel && channels.length > 0) setActiveChannel(channels[0].id);
  }, [channels, activeChannel]);

  useBreadcrumbs([{ label: "Dashboard", href: "/" }, { label: app?.name ?? "…" }]);

  return (
    <div className="grid gap-6">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <div className="flex size-11 items-center justify-center rounded-xl bg-primary/12 text-primary">
            <Rocket className="size-5" />
          </div>
          <div>
            <h1 className="text-2xl font-semibold tracking-tight">{app?.name ?? <Skeleton className="h-7 w-40" />}</h1>
            <p className="text-muted-foreground text-sm">{app?.bundleId}</p>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <StatTile label="Channels" value={channels.length} icon={GitBranch} />
        <StatTile label="Devices seen" value={devicesData?.devices.length ?? 0} icon={Smartphone} />
        <StatTile
          label="Platform"
          value={app ? { ios: "iOS", android: "Android", both: "iOS + Android" }[app.platform] : "—"}
          icon={Rocket}
        />
      </div>

      <div>
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-sm font-semibold">Channels</h2>
          <NewChannelDialog appId={appId} onCreated={refetchChannels} />
        </div>

        {isLoadingChannels && <Skeleton className="h-40" />}

        {!isLoadingChannels && channels.length === 0 && (
          <Card>
            <CardContent className="text-muted-foreground py-12 text-center text-sm">
              No channels yet — create one to start shipping releases.
            </CardContent>
          </Card>
        )}

        {!isLoadingChannels && channels.length > 0 && activeChannel && (
          <Tabs value={activeChannel} onValueChange={setActiveChannel}>
            <TabsList>
              {channels.map((channel) => (
                <TabsTrigger key={channel.id} value={channel.id} className="capitalize">
                  {channel.name}
                </TabsTrigger>
              ))}
            </TabsList>
            {channels.map((channel) => (
              <TabsContent key={channel.id} value={channel.id}>
                <ChannelSummary channelId={channel.id} appId={appId} />
              </TabsContent>
            ))}
          </Tabs>
        )}
      </div>
    </div>
  );
}
