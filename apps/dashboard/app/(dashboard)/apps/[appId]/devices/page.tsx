"use client";

import * as React from "react";
import { useParams } from "next/navigation";
import { Smartphone } from "lucide-react";

import { api } from "@/lib/api";
import { useApiQuery } from "@/lib/use-api-query";
import { useBreadcrumbs } from "@/lib/breadcrumb-context";
import { formatRelativeDate } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

const PLATFORM_LABEL: Record<string, string> = { ios: "iOS", android: "Android", both: "iOS + Android" };

export default function DevicesPage() {
  const { appId } = useParams<{ appId: string }>();

  const { data: appData } = useApiQuery(() => api.apps.get(appId), [appId]);
  const { data: devicesData, isLoading } = useApiQuery(() => api.apps.devices.list(appId, 200), [appId]);
  const { data: channelsData } = useApiQuery(() => api.apps.channels.list(appId), [appId]);

  const channels = channelsData?.channels ?? [];
  const { data: releaseLabelMap, isLoading: isLoadingReleases } = useApiQuery(async () => {
    const map = new Map<string, number>();
    await Promise.all(
      channels.map(async (channel) => {
        const { releases } = await api.channels.releases.list(channel.id, 200);
        releases.forEach((r) => map.set(r.id, r.label));
      }),
    );
    return map;
  }, [channels.map((c) => c.id).join(",")]);

  useBreadcrumbs([
    { label: "Dashboard", href: "/" },
    { label: appData?.app.name ?? "…", href: appData ? `/apps/${appId}` : undefined },
    { label: "Devices" },
  ]);

  const devices = devicesData?.devices ?? [];

  return (
    <div className="grid gap-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Devices</h1>
        <p className="text-muted-foreground text-sm">Devices that have checked in for OTA updates.</p>
      </div>

      {isLoading && <Skeleton className="h-72" />}

      {!isLoading && (
        <Card className="py-0">
          <CardContent className="px-0">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Device</TableHead>
                  <TableHead>Platform</TableHead>
                  <TableHead>App version</TableHead>
                  <TableHead>Current release</TableHead>
                  <TableHead>Last seen</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {devices.length === 0 && (
                  <TableRow>
                    <TableCell colSpan={5} className="text-muted-foreground h-32 text-center">
                      <div className="flex flex-col items-center gap-2">
                        <Smartphone className="size-6 opacity-50" />
                        No devices have checked in yet.
                      </div>
                    </TableCell>
                  </TableRow>
                )}
                {devices.map((device) => (
                  <TableRow key={device.id}>
                    <TableCell className="font-mono text-xs">{device.deviceId}</TableCell>
                    <TableCell>
                      <Badge variant="outline">{PLATFORM_LABEL[device.platform] ?? device.platform}</Badge>
                    </TableCell>
                    <TableCell className="text-sm">{device.appVersion}</TableCell>
                    <TableCell className="font-mono text-sm">
                      {device.currentReleaseId
                        ? isLoadingReleases
                          ? "…"
                          : releaseLabelMap?.get(device.currentReleaseId)
                            ? `#${releaseLabelMap.get(device.currentReleaseId)}`
                            : "—"
                        : "—"}
                    </TableCell>
                    <TableCell className="text-muted-foreground text-sm">{formatRelativeDate(device.lastSeenAt)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
