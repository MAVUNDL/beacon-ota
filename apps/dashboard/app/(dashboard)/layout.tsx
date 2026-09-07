"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Loader2, RadioTower } from "lucide-react";

import { useAuth } from "@/lib/auth-context";
import { api } from "@/lib/api";
import { useApiQuery } from "@/lib/use-api-query";
import { BreadcrumbProvider } from "@/lib/breadcrumb-context";
import { AppSidebar } from "@/components/app-sidebar";
import { Topbar } from "@/components/topbar";
import { CommandPalette } from "@/components/command-palette";

export default function DashboardLayout({ children }: { children: React.ReactNode }) {
  const { user, isLoading } = useAuth();
  const router = useRouter();

  React.useEffect(() => {
    if (!isLoading && !user) router.replace("/login");
  }, [isLoading, user, router]);

  const { data: appsData, isLoading: isLoadingApps } = useApiQuery(
    () => api.apps.list(),
    [user?.id],
  );
  const { data: orgData } = useApiQuery(() => api.orgs.me(), [user?.id]);

  if (isLoading || !user) {
    return (
      <div className="flex min-h-svh items-center justify-center gap-2 text-muted-foreground">
        <RadioTower className="size-5 animate-pulse" />
        <Loader2 className="size-4 animate-spin" />
      </div>
    );
  }

  const apps = appsData?.apps ?? [];

  return (
    <BreadcrumbProvider>
      <div className="flex h-svh overflow-hidden">
        <AppSidebar orgName={orgData?.org.name ?? "…"} apps={apps} isLoadingApps={isLoadingApps} />
        <div className="flex min-w-0 flex-1 flex-col">
          <TopbarWithPalette apps={apps} />
          <main className="scrollbar-thin flex-1 overflow-y-auto">
            <div className="mx-auto w-full max-w-6xl px-6 py-8">{children}</div>
          </main>
        </div>
      </div>
    </BreadcrumbProvider>
  );
}

function TopbarWithPalette({ apps }: { apps: import("@beacon/shared").App[] }) {
  const [paletteOpen, setPaletteOpen] = React.useState(false);
  return (
    <>
      <Topbar onOpenPalette={() => setPaletteOpen(true)} />
      <CommandPalette apps={apps} open={paletteOpen} onOpenChange={setPaletteOpen} />
    </>
  );
}
