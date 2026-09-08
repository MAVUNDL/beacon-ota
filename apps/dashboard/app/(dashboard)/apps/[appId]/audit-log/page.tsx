"use client";

import { useParams } from "next/navigation";
import { History } from "lucide-react";

import { api } from "@/lib/api";
import { useApiQuery } from "@/lib/use-api-query";
import { useBreadcrumbs } from "@/lib/breadcrumb-context";
import { formatDateTime } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

const ACTION_LABEL: Record<string, string> = {
  "release.create": "Release created",
  "release.rollback_manual": "Release rolled back",
  "release.rollback_auto": "Release auto-rolled-back (crash rate)",
  "release.approve": "Release approved",
  "release.reject": "Release rejected",
  "release.promote": "Release promoted",
  "release.scheduled_activation": "Scheduled release activated",
  "channel.require_approval_changed": "Channel approval requirement changed",
  "app.auto_rollback_config_changed": "Auto-rollback config changed",
};

function describeMetadata(action: string, metadata: Record<string, unknown>): string {
  switch (action) {
    case "release.create":
      return `#${metadata.label} → ${metadata.channelName} (${metadata.status})`;
    case "release.rollback_manual":
    case "release.rollback_auto":
      return `#${metadata.label}${metadata.recoveryLabel ? ` — self-healed to #${metadata.recoveryLabel}` : ""}`;
    case "release.approve":
      return `#${metadata.label} → ${metadata.resultingStatus}`;
    case "release.reject":
      return `#${metadata.label}`;
    case "release.promote":
      return `#${metadata.fromLabel} (${metadata.fromChannelName}) → #${metadata.toLabel} (${metadata.toChannelName})`;
    case "release.scheduled_activation":
      return `#${metadata.label} in ${metadata.channelName}`;
    case "channel.require_approval_changed":
      return `${metadata.channelName}: ${metadata.requireApproval ? "now requires approval" : "no longer requires approval"}`;
    case "app.auto_rollback_config_changed":
      return `min sample ${metadata.minSampleSize ?? "default"}, threshold ${metadata.crashRateThreshold ?? "default"}`;
    default:
      return JSON.stringify(metadata);
  }
}

export default function AuditLogPage() {
  const { appId } = useParams<{ appId: string }>();
  const { data: appData } = useApiQuery(() => api.apps.get(appId), [appId]);
  const { data, isLoading } = useApiQuery(() => api.apps.auditLog(appId, 200), [appId]);

  useBreadcrumbs([
    { label: "Dashboard", href: "/" },
    { label: appData?.app.name ?? "…", href: appData ? `/apps/${appId}` : undefined },
    { label: "Audit Log" },
  ]);

  const entries = data?.entries ?? [];

  return (
    <div className="grid gap-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Audit Log</h1>
        <p className="text-muted-foreground text-sm">
          Who did what, when — rollbacks, approvals, and config changes for this app.
        </p>
      </div>

      {isLoading && <Skeleton className="h-72" />}

      {!isLoading && (
        <Card className="py-0">
          <CardContent className="px-0">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>When</TableHead>
                  <TableHead>Action</TableHead>
                  <TableHead>Details</TableHead>
                  <TableHead>Who</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {entries.length === 0 && (
                  <TableRow>
                    <TableCell colSpan={4} className="text-muted-foreground h-32 text-center">
                      <div className="flex flex-col items-center gap-2">
                        <History className="size-6 opacity-50" />
                        Nothing recorded yet.
                      </div>
                    </TableCell>
                  </TableRow>
                )}
                {entries.map((entry) => (
                  <TableRow key={entry.id}>
                    <TableCell className="text-muted-foreground text-sm whitespace-nowrap">
                      {formatDateTime(entry.createdAt)}
                    </TableCell>
                    <TableCell className="text-sm font-medium">{ACTION_LABEL[entry.action] ?? entry.action}</TableCell>
                    <TableCell className="font-mono text-xs">{describeMetadata(entry.action, entry.metadata)}</TableCell>
                    <TableCell>
                      {entry.actorName ? (
                        <span className="text-sm">{entry.actorName}</span>
                      ) : (
                        <Badge variant="outline">System</Badge>
                      )}
                    </TableCell>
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
