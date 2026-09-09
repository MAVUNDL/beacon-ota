"use client";

import Link from "next/link";
import { Database, Rocket } from "lucide-react";

import { api, ApiError } from "@/lib/api";
import { useApiQuery } from "@/lib/use-api-query";
import { useBreadcrumbs } from "@/lib/breadcrumb-context";
import { AppCard } from "@/components/app-card";
import { NewAppDialog } from "@/components/new-app-dialog";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";

export default function OrgDashboardPage() {
  useBreadcrumbs([{ label: "Dashboard" }]);
  const { data, error, isLoading, refetch } = useApiQuery(() => api.apps.list(), []);
  const apps = data?.apps ?? [];
  // The server 503s every app/release route (with `error: "not_configured"`) until an operator
  // connects a Bundling DB — a fresh instance's genuinely empty state, not the same thing as "no
  // apps created yet" (which is a real, later-lifecycle empty state that still needs the ordinary
  // "New app" prompt below). See packages/server/src/index.ts's bundling-dependent route gate.
  const notConfigured = error instanceof ApiError && error.status === 503;

  return (
    <div className="grid gap-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Apps</h1>
          <p className="text-muted-foreground text-sm">Every app in your organization, at a glance.</p>
        </div>
        {!notConfigured && <NewAppDialog onCreated={refetch} />}
      </div>

      {isLoading && (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {Array.from({ length: 3 }).map((_, i) => (
            <Skeleton key={i} className="h-36" />
          ))}
        </div>
      )}

      {!isLoading && notConfigured && (
        <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed border-border py-20 text-center">
          <div className="flex size-12 items-center justify-center rounded-full bg-primary/10 text-primary">
            <Database className="size-6" />
          </div>
          <div>
            <p className="font-medium">No database connected yet</p>
            <p className="text-muted-foreground mx-auto max-w-sm text-sm">
              Apps, releases, and devices live in a database you connect — nothing to show here until one&apos;s active.
            </p>
          </div>
          <Button asChild className="mt-1">
            <Link href="/settings/database">Connect a database</Link>
          </Button>
        </div>
      )}

      {!isLoading && !notConfigured && apps.length === 0 && (
        <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed border-border py-20 text-center">
          <div className="flex size-12 items-center justify-center rounded-full bg-primary/10 text-primary">
            <Rocket className="size-6" />
          </div>
          <div>
            <p className="font-medium">No apps yet</p>
            <p className="text-muted-foreground text-sm">Create your first app to start shipping OTA updates.</p>
          </div>
        </div>
      )}

      {!isLoading && !notConfigured && apps.length > 0 && (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {apps.map((app) => (
            <AppCard key={app.id} app={app} />
          ))}
        </div>
      )}
    </div>
  );
}
