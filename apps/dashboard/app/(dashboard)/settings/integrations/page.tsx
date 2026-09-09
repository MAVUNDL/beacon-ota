"use client";

import * as React from "react";
import { Github, Loader2 } from "lucide-react";
import { toast } from "sonner";

import { api, ApiError } from "@/lib/api";
import { useApiQuery } from "@/lib/use-api-query";
import { useBreadcrumbs } from "@/lib/breadcrumb-context";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";

/**
 * A real GitHub OAuth App connection ("Connect with GitHub"), not a pasted personal access token
 * — one per org, the same "Connect" / "Disconnect" shape any OAuth-based integration has. What it
 * unlocks: linking an app (its Settings tab) to a specific repo, after which any release with a
 * `commitSha` (already captured locally by `beacon deploy`) shows real commit detail fetched live
 * from GitHub — see packages/server/src/routes/integrations.ts.
 */
export default function IntegrationsSettingsPage() {
  useBreadcrumbs([{ label: "Settings" }, { label: "Integrations" }]);

  const { data, isLoading, refetch } = useApiQuery(() => api.integrations.github.status(), []);
  const [isConnecting, setIsConnecting] = React.useState(false);
  const [disconnectOpen, setDisconnectOpen] = React.useState(false);
  const [isDisconnecting, setIsDisconnecting] = React.useState(false);

  async function connect() {
    setIsConnecting(true);
    try {
      const { url } = await api.integrations.github.authorize();
      window.location.href = url;
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Could not start the GitHub connection");
      setIsConnecting(false);
    }
  }

  async function confirmDisconnect() {
    setIsDisconnecting(true);
    try {
      await api.integrations.github.disconnect();
      toast.success("Disconnected from GitHub");
      setDisconnectOpen(false);
      refetch();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Could not disconnect");
    } finally {
      setIsDisconnecting(false);
    }
  }

  return (
    <div className="grid gap-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Integrations</h1>
        <p className="text-muted-foreground text-sm">Connect third-party services to Beacon.</p>
      </div>

      {isLoading ? (
        <Skeleton className="h-32" />
      ) : (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Github className="size-4" />
              GitHub
            </CardTitle>
          </CardHeader>
          <CardContent className="grid gap-4">
            {!data?.configured ? (
              <p className="text-muted-foreground text-sm">
                Not available on this server — an operator needs to set{" "}
                <code className="font-mono text-xs">GITHUB_CLIENT_ID</code>/
                <code className="font-mono text-xs">GITHUB_CLIENT_SECRET</code> (a GitHub OAuth App) to enable this.
              </p>
            ) : data.connected ? (
              <>
                <div className="flex flex-wrap items-center gap-3">
                  <Badge variant="success">Connected</Badge>
                  <span className="text-sm">
                    as <span className="font-medium">{data.login}</span>
                  </span>
                </div>
                <p className="text-muted-foreground text-sm">
                  Link an app to a repo from that app&apos;s settings to see real commit detail on its releases.
                </p>
                <Button variant="outline" className="w-fit" onClick={() => setDisconnectOpen(true)}>
                  Disconnect
                </Button>
              </>
            ) : (
              <>
                <p className="text-muted-foreground text-sm">
                  Connect a GitHub account to link apps to their repos — releases with a captured commit will show
                  real commit detail (author, message, a link to GitHub).
                </p>
                <Button className="w-fit" disabled={isConnecting} onClick={connect}>
                  {isConnecting ? <Loader2 className="animate-spin" /> : <Github />}
                  Connect with GitHub
                </Button>
              </>
            )}
          </CardContent>
        </Card>
      )}

      <ConfirmDialog
        open={disconnectOpen}
        onOpenChange={setDisconnectOpen}
        title="Disconnect GitHub?"
        description="Any apps linked to a repo stay linked, but commit detail on their releases stops working until you reconnect."
        confirmLabel="Disconnect"
        destructive
        isLoading={isDisconnecting}
        onConfirm={confirmDisconnect}
      />
    </div>
  );
}
