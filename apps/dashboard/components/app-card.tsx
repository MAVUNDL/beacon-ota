"use client";

import Link from "next/link";
import type { App } from "@beacon/shared";
import { GitBranch, Rocket } from "lucide-react";

import { api } from "@/lib/api";
import { useApiQuery } from "@/lib/use-api-query";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";

const PLATFORM_LABEL: Record<App["platform"], string> = {
  ios: "iOS",
  android: "Android",
  both: "iOS + Android",
};

export function AppCard({ app }: { app: App }) {
  const { data, isLoading } = useApiQuery(() => api.apps.channels.list(app.id), [app.id]);

  return (
    <Link href={`/apps/${app.id}`} className="group block">
      <Card className="h-full transition-all group-hover:border-primary/40 group-hover:shadow-md">
        <CardHeader>
          <div className="flex items-start justify-between gap-2">
            <div className="flex size-9 items-center justify-center rounded-lg bg-primary/12 text-primary">
              <Rocket className="size-4.5" />
            </div>
            <Badge variant="outline">{PLATFORM_LABEL[app.platform]}</Badge>
          </div>
          <CardTitle className="pt-1.5 text-base">{app.name}</CardTitle>
        </CardHeader>
        <CardContent className="flex items-center justify-between">
          <p className="text-muted-foreground truncate text-xs">{app.bundleId}</p>
          <div className="text-muted-foreground flex shrink-0 items-center gap-1 text-xs">
            <GitBranch className="size-3.5" />
            {isLoading ? <Skeleton className="h-3.5 w-12" /> : <span>{data?.channels.length ?? 0} channels</span>}
          </div>
        </CardContent>
      </Card>
    </Link>
  );
}
