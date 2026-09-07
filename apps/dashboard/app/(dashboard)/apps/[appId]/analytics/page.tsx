"use client";

import * as React from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { AlertTriangle, ArrowRight, CheckCircle2, ShieldAlert, Smartphone } from "lucide-react";

import { api } from "@/lib/api";
import { useApiQuery } from "@/lib/use-api-query";
import { useBreadcrumbs } from "@/lib/breadcrumb-context";
import { ReleaseStatusBadge } from "@/components/release-status-badge";
import { StatTile } from "@/components/stat-tile";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { Skeleton } from "@/components/ui/skeleton";

const CRASH_RATE_WARNING_THRESHOLD = 0.05;

/**
 * The API doesn't expose a dedicated app-wide analytics rollup (see SPEC.md's route list), so
 * this page combines client-side: latest release per channel, then that release's own
 * /releases/:id/analytics — aggregated into org-wide totals plus a per-channel breakdown.
 */
export default function AppAnalyticsPage() {
  const { appId } = useParams<{ appId: string }>();

  const { data: appData } = useApiQuery(() => api.apps.get(appId), [appId]);
  const { data: devicesData } = useApiQuery(() => api.apps.devices.list(appId, 500), [appId]);
  const { data: channelsData, isLoading: isLoadingChannels } = useApiQuery(
    () => api.apps.channels.list(appId),
    [appId],
  );

  useBreadcrumbs([
    { label: "Dashboard", href: "/" },
    { label: appData?.app.name ?? "…", href: appData ? `/apps/${appId}` : undefined },
    { label: "Analytics" },
  ]);

  const channels = channelsData?.channels ?? [];

  const { data: perChannel, isLoading: isLoadingRollup } = useApiQuery(async () => {
    return Promise.all(
      channels.map(async (channel) => {
        const { releases } = await api.channels.releases.list(channel.id, 1);
        const latest = releases[0];
        if (!latest) return { channel, latest: null as null, analytics: null };
        const analytics = await api.releases.analytics(latest.id);
        return { channel, latest, analytics };
      }),
    );
  }, [channels.map((c) => c.id).join(",")]);

  const totals = React.useMemo(() => {
    if (!perChannel) return { installSuccess: 0, installFail: 0, crashCount: 0 };
    return perChannel.reduce(
      (acc, row) => {
        if (!row.analytics) return acc;
        return {
          installSuccess: acc.installSuccess + row.analytics.summary.installSuccessCount,
          installFail: acc.installFail + row.analytics.summary.installFailCount,
          crashCount: acc.crashCount + row.analytics.summary.crashCount,
        };
      },
      { installSuccess: 0, installFail: 0, crashCount: 0 },
    );
  }, [perChannel]);

  const overallCrashRate =
    totals.installSuccess + totals.crashCount > 0
      ? totals.crashCount / (totals.installSuccess + totals.crashCount)
      : 0;
  const crashIsHigh = overallCrashRate >= CRASH_RATE_WARNING_THRESHOLD;

  const isLoading = isLoadingChannels || isLoadingRollup;

  return (
    <div className="grid gap-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Analytics</h1>
        <p className="text-muted-foreground text-sm">
          Rolled up from each channel&apos;s latest release — drill into a release for its full history.
        </p>
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatTile label="Devices seen" value={devicesData?.devices.length ?? 0} icon={Smartphone} />
        <StatTile label="Install successes" value={totals.installSuccess} icon={CheckCircle2} tone="success" />
        <StatTile label="Install failures" value={totals.installFail} icon={AlertTriangle} tone={totals.installFail > 0 ? "warning" : "default"} />
        <StatTile
          label="Overall crash rate"
          value={`${(overallCrashRate * 100).toFixed(1)}%`}
          icon={crashIsHigh ? AlertTriangle : ShieldAlert}
          tone={crashIsHigh ? "destructive" : "success"}
        />
      </div>

      <div className="grid gap-4">
        <h2 className="text-sm font-semibold">By channel</h2>
        {isLoading && <Skeleton className="h-40" />}
        {!isLoading && perChannel?.length === 0 && (
          <Card>
            <CardContent className="text-muted-foreground py-12 text-center text-sm">No channels yet.</CardContent>
          </Card>
        )}
        {!isLoading &&
          perChannel?.map(({ channel, latest, analytics }) => (
            <Card key={channel.id}>
              <CardHeader>
                <div className="flex items-center justify-between">
                  <CardTitle className="capitalize">{channel.name}</CardTitle>
                  {latest && (
                    <Button asChild variant="ghost" size="sm">
                      <Link href={`/apps/${appId}/channels/${channel.id}/releases/${latest.id}`}>
                        Release #{latest.label} <ArrowRight />
                      </Link>
                    </Button>
                  )}
                </div>
              </CardHeader>
              <CardContent>
                {!latest && <p className="text-muted-foreground text-sm">No releases shipped yet.</p>}
                {latest && analytics && (
                  <div className="grid gap-4 sm:grid-cols-3">
                    <div>
                      <p className="text-muted-foreground text-xs">Status</p>
                      <div className="mt-1">
                        <ReleaseStatusBadge status={latest.status} />
                      </div>
                    </div>
                    <div>
                      <div className="mb-1.5 flex items-center justify-between text-xs">
                        <span className="text-muted-foreground">Rollout</span>
                        <span className="font-medium tabular-nums">{latest.rolloutPercentage}%</span>
                      </div>
                      <Progress value={latest.rolloutPercentage} />
                    </div>
                    <div>
                      <p className="text-muted-foreground text-xs">Crash rate</p>
                      <p
                        className={`text-lg font-semibold tabular-nums ${
                          analytics.summary.crashRate >= CRASH_RATE_WARNING_THRESHOLD ? "text-destructive" : ""
                        }`}
                      >
                        {(analytics.summary.crashRate * 100).toFixed(1)}%
                      </p>
                    </div>
                  </div>
                )}
              </CardContent>
            </Card>
          ))}
      </div>
    </div>
  );
}
