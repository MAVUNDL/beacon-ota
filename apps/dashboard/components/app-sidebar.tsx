"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import type { App } from "@beacon/shared";
import {
  BarChart3,
  ChevronsLeft,
  ChevronsRight,
  Database,
  Github,
  History,
  KeyRound,
  LayoutGrid,
  RadioTower,
  Rocket,
  Smartphone,
  Users,
} from "lucide-react";

import { cn } from "@/lib/utils";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";

const SIDEBAR_COLLAPSE_KEY = "beacon.sidebarCollapsed";

function NavLink({
  href,
  icon: Icon,
  label,
  collapsed,
  active,
}: {
  href: string;
  icon: React.ElementType;
  label: string;
  collapsed: boolean;
  active: boolean;
}) {
  return (
    <Link
      href={href}
      title={collapsed ? label : undefined}
      className={cn(
        "group flex items-center gap-2.5 rounded-md px-2.5 py-1.5 text-sm font-medium transition-colors",
        active
          ? "bg-primary/12 text-primary"
          : "text-sidebar-foreground/70 hover:bg-sidebar-foreground/5 hover:text-sidebar-foreground",
      )}
    >
      <Icon className="size-4 shrink-0" />
      {!collapsed && <span className="truncate">{label}</span>}
    </Link>
  );
}

export function AppSidebar({
  orgName,
  apps,
  isLoadingApps,
}: {
  orgName: string;
  apps: App[];
  isLoadingApps: boolean;
}) {
  const pathname = usePathname();
  const [collapsed, setCollapsed] = React.useState(false);

  React.useEffect(() => {
    try {
      setCollapsed(window.localStorage.getItem(SIDEBAR_COLLAPSE_KEY) === "1");
    } catch {
      /* noop */
    }
  }, []);

  function toggleCollapsed() {
    setCollapsed((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(SIDEBAR_COLLAPSE_KEY, next ? "1" : "0");
      } catch {
        /* noop */
      }
      return next;
    });
  }

  const activeAppId = pathname.match(/^\/apps\/([^/]+)/)?.[1];

  return (
    <aside
      className={cn(
        "bg-sidebar border-sidebar-border flex h-svh shrink-0 flex-col border-r transition-[width] duration-200",
        collapsed ? "w-16" : "w-64",
      )}
    >
      <div className="flex h-14 items-center gap-2 px-4">
        <div className="flex size-7 shrink-0 items-center justify-center rounded-md bg-primary/15 text-primary">
          <RadioTower className="size-4" />
        </div>
        {!collapsed && (
          <div className="min-w-0">
            <p className="truncate text-sm leading-tight font-semibold">Beacon</p>
            <p className="text-sidebar-foreground/50 truncate text-xs leading-tight">{orgName}</p>
          </div>
        )}
      </div>
      <Separator className="bg-sidebar-border" />

      <nav className="flex flex-1 flex-col gap-4 overflow-y-auto px-2 py-3">
        <div className="grid gap-0.5">
          <NavLink href="/" icon={LayoutGrid} label="Dashboard" collapsed={collapsed} active={pathname === "/"} />
        </div>

        <div className="grid gap-0.5">
          {!collapsed && (
            <p className="text-sidebar-foreground/40 px-2.5 py-1 text-[11px] font-semibold tracking-wider uppercase">
              Apps
            </p>
          )}
          {isLoadingApps &&
            Array.from({ length: 3 }).map((_, i) => (
              <Skeleton key={i} className={cn("mx-2.5 my-1 h-5", collapsed ? "w-5" : "w-40")} />
            ))}
          {!isLoadingApps && apps.length === 0 && !collapsed && (
            <p className="text-sidebar-foreground/40 px-2.5 py-1 text-xs">No apps yet</p>
          )}
          {apps.map((app) => {
            const isActive = app.id === activeAppId;
            return (
              <div key={app.id}>
                <NavLink
                  href={`/apps/${app.id}`}
                  icon={Rocket}
                  label={app.name}
                  collapsed={collapsed}
                  active={isActive && pathname === `/apps/${app.id}`}
                />
                {isActive && !collapsed && (
                  <div className="mt-0.5 ml-4 grid gap-0.5 border-l border-sidebar-border pl-3">
                    <NavLink
                      href={`/apps/${app.id}/devices`}
                      icon={Smartphone}
                      label="Devices"
                      collapsed={false}
                      active={pathname === `/apps/${app.id}/devices`}
                    />
                    <NavLink
                      href={`/apps/${app.id}/analytics`}
                      icon={BarChart3}
                      label="Analytics"
                      collapsed={false}
                      active={pathname === `/apps/${app.id}/analytics`}
                    />
                    <NavLink
                      href={`/apps/${app.id}/team`}
                      icon={Users}
                      label="Team"
                      collapsed={false}
                      active={pathname === `/apps/${app.id}/team`}
                    />
                    <NavLink
                      href={`/apps/${app.id}/audit-log`}
                      icon={History}
                      label="Audit Log"
                      collapsed={false}
                      active={pathname === `/apps/${app.id}/audit-log`}
                    />
                  </div>
                )}
              </div>
            );
          })}
        </div>

        <div className="mt-auto grid gap-0.5">
          {!collapsed && (
            <p className="text-sidebar-foreground/40 px-2.5 py-1 text-[11px] font-semibold tracking-wider uppercase">
              Settings
            </p>
          )}
          <NavLink
            href="/settings/team"
            icon={Users}
            label="Team"
            collapsed={collapsed}
            active={pathname === "/settings/team"}
          />
          <NavLink
            href="/settings/api-keys"
            icon={KeyRound}
            label="API keys"
            collapsed={collapsed}
            active={pathname === "/settings/api-keys"}
          />
          <NavLink
            href="/settings/database"
            icon={Database}
            label="Database"
            collapsed={collapsed}
            active={pathname === "/settings/database"}
          />
          <NavLink
            href="/settings/integrations"
            icon={Github}
            label="Integrations"
            collapsed={collapsed}
            active={pathname === "/settings/integrations"}
          />
        </div>
      </nav>

      <Separator className="bg-sidebar-border" />
      <button
        onClick={toggleCollapsed}
        className="text-sidebar-foreground/50 hover:text-sidebar-foreground flex h-10 items-center gap-2 px-4 text-xs transition-colors"
      >
        {collapsed ? <ChevronsRight className="size-4" /> : <ChevronsLeft className="size-4" />}
        {!collapsed && "Collapse"}
      </button>
    </aside>
  );
}
