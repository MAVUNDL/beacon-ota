"use client";

import * as React from "react";
import { useParams } from "next/navigation";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Gauge,
  HardDrive,
  Pause,
  Rocket,
  RotateCcw,
  ShieldAlert,
  X,
  Zap,
} from "lucide-react";
import { toast } from "sonner";

import { api, ApiError } from "@/lib/api";
import { useApiQuery } from "@/lib/use-api-query";
import { useBreadcrumbs } from "@/lib/breadcrumb-context";
import { diffSavingsPercent, formatBytes, formatDateTime } from "@/lib/utils";
import { AdoptionChart } from "@/components/charts/adoption-chart";
import { EventBreakdownChart } from "@/components/charts/event-breakdown-chart";
import { AllowlistDialog } from "@/components/allowlist-dialog";
import { BundleDiffView } from "@/components/bundle-diff-view";
import { BundleFilesView } from "@/components/bundle-files-view";
import { CommitInfo } from "@/components/commit-info";
import { CompareToSelector } from "@/components/compare-to-selector";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { ProjectFilesView } from "@/components/project-files-view";
import { PromoteReleaseDialog } from "@/components/promote-release-dialog";
import { QaTestLab } from "@/components/qa-test-lab";
import { ReleaseStatusBadge } from "@/components/release-status-badge";
import { RolloutSlider } from "@/components/rollout-slider";
import { SourceDiffView } from "@/components/source-diff-view";
import { StatTile } from "@/components/stat-tile";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

const CRASH_RATE_WARNING_THRESHOLD = 0.05;

export default function ReleaseDetailPage() {
  const { appId, channelId, releaseId } = useParams<{ appId: string; channelId: string; releaseId: string }>();
  const [rollbackOpen, setRollbackOpen] = React.useState(false);
  const [isRollingBack, setIsRollingBack] = React.useState(false);
  const [isMutatingStatus, setIsMutatingStatus] = React.useState(false);
  const [isReviewing, setIsReviewing] = React.useState(false);
  const [compareToReleaseId, setCompareToReleaseId] = React.useState<string | null>(null);

  const { data: appData } = useApiQuery(() => api.apps.get(appId), [appId]);
  const { data: channelsData } = useApiQuery(() => api.apps.channels.list(appId), [appId]);
  const { data: releaseData, isLoading: isLoadingRelease, refetch: refetchRelease } = useApiQuery(
    () => api.releases.get(releaseId),
    [releaseId],
  );
  const { data: analytics, isLoading: isLoadingAnalytics, refetch: refetchAnalytics } = useApiQuery(
    () => api.releases.analytics(releaseId),
    [releaseId],
  );

  const release = releaseData?.release;
  const app = appData?.app;
  const channel = channelsData?.channels.find((c) => c.id === channelId);

  useBreadcrumbs([
    { label: "Dashboard", href: "/" },
    { label: app?.name ?? "…", href: app ? `/apps/${app.id}` : undefined },
    { label: channel ? `${channel.name} channel` : "…", href: channel ? `/apps/${appId}/channels/${channelId}` : undefined },
    { label: release ? `Release #${release.label}` : "…" },
  ]);

  function refetchAll() {
    refetchRelease();
    refetchAnalytics();
  }

  async function rollback() {
    if (!release) return;
    setIsRollingBack(true);
    try {
      const { recoveryRelease } = await api.releases.rollback(release.id);
      if (recoveryRelease) {
        toast.success(
          `Rolled back #${release.label} — self-healed as #${recoveryRelease.label} ` +
            `(${recoveryRelease.rolloutPercentage}%). Affected devices recover on their next check.`,
        );
      } else {
        toast.success(
          `Release #${release.label} rolled back — no earlier release to auto-recover to, so ` +
            "affected devices will stay on it until a new release is deployed.",
        );
      }
      setRollbackOpen(false);
      refetchAll();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Could not roll back release");
    } finally {
      setIsRollingBack(false);
    }
  }

  async function setStatus(status: "active" | "paused", rolloutPercentage?: number) {
    if (!release) return;
    setIsMutatingStatus(true);
    try {
      await api.releases.update(release.id, { status, ...(rolloutPercentage !== undefined ? { rolloutPercentage } : {}) });
      toast.success(status === "paused" ? "Release paused" : "Release resumed");
      refetchAll();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Could not update release");
    } finally {
      setIsMutatingStatus(false);
    }
  }

  async function promoteToFull() {
    if (!release) return;
    setIsMutatingStatus(true);
    try {
      await api.releases.update(release.id, { rolloutPercentage: 100, status: "active" });
      toast.success("Promoted to 100% rollout");
      refetchAll();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Could not promote release");
    } finally {
      setIsMutatingStatus(false);
    }
  }

  async function approve() {
    if (!release) return;
    setIsReviewing(true);
    try {
      const { release: updated } = await api.releases.approve(release.id);
      toast.success(`Release #${updated.label} approved — now active at ${updated.rolloutPercentage}%.`);
      refetchAll();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Could not approve release");
    } finally {
      setIsReviewing(false);
    }
  }

  async function reject() {
    if (!release) return;
    setIsReviewing(true);
    try {
      await api.releases.reject(release.id);
      toast.success(`Release #${release.label} rejected — it never went live.`);
      refetchAll();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Could not reject release");
    } finally {
      setIsReviewing(false);
    }
  }

  if (isLoadingRelease || !release) {
    return (
      <div className="grid gap-6">
        <Skeleton className="h-10 w-64" />
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {Array.from({ length: 4 }).map((_, i) => (
            <Skeleton key={i} className="h-24" />
          ))}
        </div>
        <Skeleton className="h-72" />
      </div>
    );
  }

  const savings = diffSavingsPercent(release.bundleSize, release.diffSize);
  const crashRate = analytics?.summary.crashRate ?? 0;
  const crashIsHigh = crashRate >= CRASH_RATE_WARNING_THRESHOLD;
  const isTerminal = release.status === "rolled_back" || release.status === "disabled";
  const isPending = release.status === "pending_approval";
  const isScheduled = release.status === "scheduled";
  const isOwnRelease = release.authorIsSelf;

  return (
    <div className="grid gap-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex items-center gap-2.5">
            <h1 className="font-mono text-2xl font-semibold tracking-tight">Release #{release.label}</h1>
            <ReleaseStatusBadge status={release.status} />
            {release.isMandatory && <Badge variant="warning">Mandatory</Badge>}
          </div>
          <p className="text-muted-foreground mt-1 text-sm">
            Targets {release.targetAppVersion} · Shipped {formatDateTime(release.createdAt)}
            {release.ciKeyName ? (
              // Same null-authorName shape as a system action (e.g. crash-triggered auto-rollback)
              // — ciKeyName is what actually distinguishes "a CI pipeline shipped this."
              <>
                {" "}
                by <Badge variant="outline">CI · {release.ciKeyName}</Badge>
              </>
            ) : (
              release.authorName && <> by {release.authorName}</>
            )}
            {release.promotedFromReleaseId && <> · promoted from another channel</>}
            {isScheduled && release.scheduledActivationAt && (
              <> · ⏱ activates automatically at {formatDateTime(release.scheduledActivationAt)}</>
            )}
          </p>
          {release.description && <p className="mt-2 max-w-2xl text-sm">{release.description}</p>}
          {release.secretScanFindings && release.secretScanFindings.length > 0 && (
            <div className="border-warning/40 bg-warning/10 mt-3 max-w-2xl rounded-md border p-3 text-xs">
              <p className="text-warning font-medium">
                ⚠ {release.secretScanFindings.length} possible secret{release.secretScanFindings.length === 1 ? "" : "s"} found in
                this bundle
              </p>
              <ul className="text-muted-foreground mt-1 grid gap-0.5">
                {release.secretScanFindings.map((f, i) => (
                  <li key={i} className="font-mono">
                    [{f.severity}] {f.kind}: {f.redacted}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>

        <div className="flex flex-wrap gap-2">
          {isPending ? (
            <>
              <Button disabled={isReviewing || isOwnRelease} onClick={approve} title={isOwnRelease ? "You can't approve your own release — ask a teammate" : undefined}>
                <Check /> Approve
              </Button>
              <Button
                variant="outline"
                disabled={isReviewing || isOwnRelease}
                onClick={reject}
                title={isOwnRelease ? "You can't reject your own release — ask a teammate" : undefined}
              >
                <X /> Reject
              </Button>
              {isOwnRelease && (
                <span className="text-muted-foreground self-center text-xs">
                  Awaiting a teammate&apos;s review — you can&apos;t approve your own release.
                </span>
              )}
            </>
          ) : (
            <>
              {isScheduled && (
                <Button variant="outline" disabled={isMutatingStatus} onClick={() => setStatus("active")}>
                  <Rocket /> Activate now
                </Button>
              )}
              {release.status === "active" && (
                <Button variant="outline" disabled={isMutatingStatus} onClick={() => setStatus("paused")}>
                  <Pause /> Pause
                </Button>
              )}
              {release.status === "paused" && (
                <Button variant="outline" disabled={isMutatingStatus} onClick={() => setStatus("active")}>
                  <Rocket /> Resume
                </Button>
              )}
              {!isTerminal && !isScheduled && release.rolloutPercentage < 100 && (
                <Button variant="outline" disabled={isMutatingStatus} onClick={promoteToFull}>
                  <Zap /> Promote to 100%
                </Button>
              )}
            </>
          )}
          {channelsData && (
            <PromoteReleaseDialog
              release={release}
              appId={appId}
              currentChannelId={channelId}
              channels={channelsData.channels}
            />
          )}
          <AllowlistDialog releaseId={release.id} releaseLabel={release.label} />
          <Button variant="destructive" disabled={isTerminal || isPending || isScheduled} onClick={() => setRollbackOpen(true)}>
            <RotateCcw /> Rollback
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatTile
          label="Crash rate"
          value={`${(crashRate * 100).toFixed(1)}%`}
          icon={crashIsHigh ? AlertTriangle : ShieldAlert}
          tone={crashIsHigh ? "destructive" : "success"}
          hint={crashIsHigh ? "Above the 5% auto-rollback threshold" : "Within safe range"}
        />
        <StatTile
          label="Install successes"
          value={analytics?.summary.installSuccessCount ?? 0}
          icon={CheckCircle2}
          tone="success"
          hint={`${analytics?.summary.installFailCount ?? 0} failed installs`}
        />
        <StatTile
          label="Bundle size"
          value={formatBytes(release.bundleSize)}
          icon={HardDrive}
          hint={release.diffSize ? `Patch: ${formatBytes(release.diffSize)}` : "No previous release to diff against"}
        />
        <StatTile
          label="Patch savings"
          value={savings !== null ? `${savings}%` : "—"}
          icon={Gauge}
          tone={savings !== null && savings > 0 ? "success" : "default"}
          hint={savings !== null ? `Patch is ${savings}% smaller than the full bundle` : "Full bundle shipped"}
        />
      </div>

      <Card>
        <CardContent className="pt-1">
          <RolloutSlider
            releaseId={release.id}
            initialValue={release.rolloutPercentage}
            disabled={isTerminal || isPending || isScheduled}
            onChanged={() => refetchRelease()}
          />
        </CardContent>
      </Card>

      <Tabs defaultValue="overview">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <TabsList>
            <TabsTrigger value="overview">Overview</TabsTrigger>
            <TabsTrigger value="changes">Changes</TabsTrigger>
            <TabsTrigger value="files">Files</TabsTrigger>
            <TabsTrigger value="source">Source</TabsTrigger>
            <TabsTrigger value="project">Project Files</TabsTrigger>
            <TabsTrigger value="qa">QA Test Lab</TabsTrigger>
          </TabsList>
          <CompareToSelector appId={appId} currentReleaseId={release.id} value={compareToReleaseId} onChange={setCompareToReleaseId} />
        </div>
        <TabsContent value="overview" className="grid gap-4 lg:grid-cols-2">
          <Card>
            <CardHeader>
              <CardTitle>Adoption over time</CardTitle>
            </CardHeader>
            <CardContent>
              {isLoadingAnalytics ? (
                <Skeleton className="h-64" />
              ) : (
                <AdoptionChart data={analytics?.adoptionByDay ?? []} />
              )}
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Event breakdown</CardTitle>
            </CardHeader>
            <CardContent>
              {isLoadingAnalytics ? (
                <Skeleton className="h-64" />
              ) : (
                <EventBreakdownChart data={analytics?.eventCounts ?? []} />
              )}
            </CardContent>
          </Card>
        </TabsContent>
        <TabsContent value="changes">
          <BundleDiffView releaseId={release.id} compareToReleaseId={compareToReleaseId ?? undefined} />
        </TabsContent>
        <TabsContent value="files">
          <BundleFilesView releaseId={release.id} compareToReleaseId={compareToReleaseId ?? undefined} />
        </TabsContent>
        <TabsContent value="source">
          {compareToReleaseId && (
            <p className="text-muted-foreground mb-3 text-xs">
              The &quot;Compare to&quot; picker above only affects Changes/Files — Source always compares against
              the immediately preceding release, since it&apos;s a diff captured once at deploy time, not
              recomputed on demand.
            </p>
          )}
          <CommitInfo releaseId={release.id} />
          <SourceDiffView releaseId={release.id} />
        </TabsContent>
        <TabsContent value="project">
          <ProjectFilesView releaseId={release.id} />
        </TabsContent>
        <TabsContent value="qa">
          <QaTestLab releaseId={release.id} />
        </TabsContent>
      </Tabs>

      <ConfirmDialog
        open={rollbackOpen}
        onOpenChange={setRollbackOpen}
        title={`Roll back release #${release.label}?`}
        description="This immediately sets rollout to 0% and marks the release as rolled back. Devices already on it will fall back to the last good release on their next check-in."
        confirmLabel="Roll back"
        destructive
        isLoading={isRollingBack}
        onConfirm={rollback}
      />
    </div>
  );
}
