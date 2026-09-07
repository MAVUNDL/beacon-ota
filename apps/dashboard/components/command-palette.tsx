"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import type { App } from "@beacon/shared";
import { LayoutGrid, Moon, Sun, KeyRound, Users, Smartphone, BarChart3, Rocket } from "lucide-react";
import { useTheme } from "next-themes";

import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from "@/components/ui/command";

const PLATFORM_ICON: Record<string, string> = { ios: "iOS", android: "Android", both: "iOS + Android" };

export function CommandPalette({
  apps,
  open,
  onOpenChange,
}: {
  apps: App[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const router = useRouter();
  const { setTheme, resolvedTheme } = useTheme();

  React.useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "k" && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        onOpenChange(!open);
      }
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open, onOpenChange]);

  function go(path: string) {
    onOpenChange(false);
    router.push(path);
  }

  return (
    <CommandDialog open={open} onOpenChange={onOpenChange}>
      <CommandInput placeholder="Jump to an app, a settings page, or run a command…" />
      <CommandList>
        <CommandEmpty>No results found.</CommandEmpty>
        <CommandGroup heading="Navigation">
          <CommandItem onSelect={() => go("/")}>
            <LayoutGrid /> Dashboard
          </CommandItem>
          <CommandItem onSelect={() => go("/settings/team")}>
            <Users /> Team settings
          </CommandItem>
          <CommandItem onSelect={() => go("/settings/api-keys")}>
            <KeyRound /> API keys
          </CommandItem>
        </CommandGroup>
        {apps.length > 0 && (
          <>
            <CommandSeparator />
            <CommandGroup heading="Apps">
              {apps.map((app) => (
                <CommandItem key={app.id} value={`${app.name} ${app.slug}`} onSelect={() => go(`/apps/${app.id}`)}>
                  <Rocket />
                  <span>{app.name}</span>
                  <span className="text-muted-foreground ml-auto text-xs">
                    {PLATFORM_ICON[app.platform] ?? app.platform}
                  </span>
                </CommandItem>
              ))}
            </CommandGroup>
            <CommandSeparator />
            <CommandGroup heading="Quick jump">
              {apps.map((app) => (
                <React.Fragment key={app.id}>
                  <CommandItem
                    value={`${app.name} devices`}
                    onSelect={() => go(`/apps/${app.id}/devices`)}
                  >
                    <Smartphone /> {app.name} — Devices
                  </CommandItem>
                  <CommandItem
                    value={`${app.name} analytics`}
                    onSelect={() => go(`/apps/${app.id}/analytics`)}
                  >
                    <BarChart3 /> {app.name} — Analytics
                  </CommandItem>
                </React.Fragment>
              ))}
            </CommandGroup>
          </>
        )}
        <CommandSeparator />
        <CommandGroup heading="Preferences">
          <CommandItem onSelect={() => { setTheme(resolvedTheme === "dark" ? "light" : "dark"); onOpenChange(false); }}>
            {resolvedTheme === "dark" ? <Sun /> : <Moon />}
            Toggle theme
          </CommandItem>
        </CommandGroup>
      </CommandList>
    </CommandDialog>
  );
}
