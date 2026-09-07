"use client";

import * as React from "react";
import Link from "next/link";
import { ChevronRight, LogOut, Search } from "lucide-react";

import { useAuth } from "@/lib/auth-context";
import { useBreadcrumbItems } from "@/lib/breadcrumb-context";
import { cn, initials } from "@/lib/utils";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ThemeToggle } from "@/components/theme-toggle";

export function Topbar({ onOpenPalette }: { onOpenPalette: () => void }) {
  const { user, logout } = useAuth();
  const items = useBreadcrumbItems();
  const isMac = typeof navigator !== "undefined" && /Mac/.test(navigator.platform);

  return (
    <header className="bg-background/80 sticky top-0 z-30 flex h-14 shrink-0 items-center gap-3 border-b border-border/60 px-4 backdrop-blur-sm">
      <nav className="flex min-w-0 flex-1 items-center gap-1.5 text-sm">
        {items.length === 0 ? (
          <span className="text-muted-foreground">Beacon</span>
        ) : (
          items.map((item, i) => {
            const isLast = i === items.length - 1;
            return (
              <React.Fragment key={`${item.label}-${i}`}>
                {i > 0 && <ChevronRight className="text-muted-foreground/50 size-3.5 shrink-0" />}
                {item.href && !isLast ? (
                  <Link
                    href={item.href}
                    className="text-muted-foreground hover:text-foreground truncate transition-colors"
                  >
                    {item.label}
                  </Link>
                ) : (
                  <span className={cn("truncate", isLast ? "text-foreground font-medium" : "text-muted-foreground")}>
                    {item.label}
                  </span>
                )}
              </React.Fragment>
            );
          })
        )}
      </nav>

      <button
        onClick={onOpenPalette}
        className="text-muted-foreground hover:bg-accent hover:text-accent-foreground flex items-center gap-2 rounded-md border border-border/60 px-2.5 py-1.5 text-xs transition-colors"
      >
        <Search className="size-3.5" />
        <span className="hidden sm:inline">Search…</span>
        <kbd className="bg-muted ml-1 rounded border border-border/60 px-1.5 py-0.5 font-mono text-[10px]">
          {isMac ? "⌘K" : "Ctrl K"}
        </kbd>
      </button>

      <ThemeToggle />

      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon" className="rounded-full">
            <Avatar className="size-8">
              <AvatarFallback>{user ? initials(user.name) : "?"}</AvatarFallback>
            </Avatar>
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-56">
          <DropdownMenuLabel className="font-normal">
            <p className="truncate text-sm font-medium">{user?.name}</p>
            <p className="text-muted-foreground truncate text-xs">{user?.email}</p>
          </DropdownMenuLabel>
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onSelect={() => logout()}>
            <LogOut /> Sign out
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </header>
  );
}
