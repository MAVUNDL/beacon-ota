"use client";

import { Rocket } from "lucide-react";

import { api } from "@/lib/api";
import { useApiQuery } from "@/lib/use-api-query";
import { useBreadcrumbs } from "@/lib/breadcrumb-context";
import { AppCard } from "@/components/app-card";
import { NewAppDialog } from "@/components/new-app-dialog";
import { Skeleton } from "@/components/ui/skeleton";

export default function OrgDashboardPage() {
  useBreadcrumbs([{ label: "Dashboard" }]);
  const { data, isLoading, refetch } = useApiQuery(() => api.apps.list(), []);
  const apps = data?.apps ?? [];

  return (
    <div className="grid gap-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Apps</h1>
          <p className="text-muted-foreground text-sm">Every app in your organization, at a glance.</p>
        </div>
        <NewAppDialog onCreated={refetch} />
      </div>

      {isLoading && (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {Array.from({ length: 3 }).map((_, i) => (
            <Skeleton key={i} className="h-36" />
          ))}
        </div>
      )}

      {!isLoading && apps.length === 0 && (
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

      {!isLoading && apps.length > 0 && (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {apps.map((app) => (
            <AppCard key={app.id} app={app} />
          ))}
        </div>
      )}
    </div>
  );
}
