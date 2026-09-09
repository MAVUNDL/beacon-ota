"use client";

import * as React from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { ArrowRight, Check, GitBranch, Github, Loader2, Rocket, Smartphone, Unlink } from "lucide-react";
import { toast } from "sonner";

import { api, ApiError } from "@/lib/api";
import { useApiQuery } from "@/lib/use-api-query";
import { useBreadcrumbs } from "@/lib/breadcrumb-context";
import { formatRelativeDate } from "@/lib/utils";
import { NewChannelDialog } from "@/components/new-channel-dialog";
import { ReleaseStatusBadge } from "@/components/release-status-badge";
import { StatTile } from "@/components/stat-tile";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Progress } from "@/components/ui/progress";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

/**
 * "Link a repo" for real commit detail on this app's releases (Settings > Integrations > GitHub
 * has to be connected first — this card says so plainly rather than pretending the picker works
 * without it). Picking a repo re-validates the org's GitHub connection can actually reach it
 * server-side before saving — see `PATCH /apps/:appId/github` in
 * packages/server/src/routes/integrations.ts.
 */
function GitHubRepoCard({ appId, owner, repo, onLinked }: { appId: string; owner: string | null; repo: string | null; onLinked: () => void }) {
  const { data: status } = useApiQuery(() => api.integrations.github.status(), []);
  const [pickerOpen, setPickerOpen] = React.useState(false);
  const [repos, setRepos] = React.useState<{ owner: string; name: string; fullName: string }[] | null>(null);
  const [isLoadingRepos, setIsLoadingRepos] = React.useState(false);
  const [isSaving, setIsSaving] = React.useState(false);

  async function openPicker() {
    setPickerOpen(true);
    if (repos) return;
    setIsLoadingRepos(true);
    try {
      const { repos: list } = await api.integrations.github.repos();
      setRepos(list);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Could not load repositories");
      setPickerOpen(false);
    } finally {
      setIsLoadingRepos(false);
    }
  }

  async function selectRepo(nextOwner: string, nextRepo: string) {
    setIsSaving(true);
    try {
      await api.apps.linkGithub(appId, { owner: nextOwner, repo: nextRepo });
      toast.success(`Linked to ${nextOwner}/${nextRepo}`);
      setPickerOpen(false);
      onLinked();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Could not link this repo");
    } finally {
      setIsSaving(false);
    }
  }

  async function unlink() {
    setIsSaving(true);
    try {
      await api.apps.linkGithub(appId, { owner: null, repo: null });
      toast.success("Unlinked");
      onLinked();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Could not unlink");
    } finally {
      setIsSaving(false);
    }
  }

  return (
    <Card>
      <CardContent className="flex flex-wrap items-center justify-between gap-3 py-4">
        <div className="flex items-center gap-3">
          <Github className="text-muted-foreground size-4" />
          {owner && repo ? (
            <span className="text-sm">
              Linked to <span className="font-medium">{owner}/{repo}</span>
            </span>
          ) : (
            <span className="text-muted-foreground text-sm">Not linked to a GitHub repo</span>
          )}
        </div>
        {status?.connected ? (
          <div className="flex gap-2">
            <Button variant="outline" size="sm" disabled={isSaving} onClick={openPicker}>
              {owner ? "Change repo" : "Link a repo"}
            </Button>
            {owner && (
              <Button variant="ghost" size="sm" disabled={isSaving} onClick={unlink}>
                <Unlink /> Unlink
              </Button>
            )}
          </div>
        ) : (
          <Button asChild variant="outline" size="sm">
            <Link href="/settings/integrations">Connect GitHub first</Link>
          </Button>
        )}
      </CardContent>

      <Dialog open={pickerOpen} onOpenChange={setPickerOpen}>
        <DialogContent className="p-0">
          <DialogHeader className="px-4 pt-4">
            <DialogTitle>Link a GitHub repo</DialogTitle>
          </DialogHeader>
          <Command>
            <CommandInput placeholder="Search repositories…" />
            <CommandList>
              {isLoadingRepos ? (
                <div className="text-muted-foreground flex items-center justify-center gap-2 py-8 text-sm">
                  <Loader2 className="size-4 animate-spin" /> Loading repositories…
                </div>
              ) : (
                <>
                  <CommandEmpty>No repositories found.</CommandEmpty>
                  <CommandGroup>
                    {(repos ?? []).map((r) => (
                      <CommandItem key={r.fullName} value={r.fullName} onSelect={() => selectRepo(r.owner, r.name)}>
                        {r.fullName === (owner && repo ? `${owner}/${repo}` : undefined) && <Check className="size-4" />}
                        {r.fullName}
                      </CommandItem>
                    ))}
                  </CommandGroup>
                </>
              )}
            </CommandList>
          </Command>
        </DialogContent>
      </Dialog>
    </Card>
  );
}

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

  const { data: appData, refetch: refetchApp } = useApiQuery(() => api.apps.get(appId), [appId]);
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

      {app && <GitHubRepoCard appId={appId} owner={app.githubOwner} repo={app.githubRepo} onLinked={refetchApp} />}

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
