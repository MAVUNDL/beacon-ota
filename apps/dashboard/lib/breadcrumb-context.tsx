"use client";

import * as React from "react";

export type BreadcrumbItem = { label: string; href?: string };

type BreadcrumbContextValue = {
  items: BreadcrumbItem[];
  setItems: (items: BreadcrumbItem[]) => void;
};

const BreadcrumbContext = React.createContext<BreadcrumbContextValue | null>(null);

export function BreadcrumbProvider({ children }: { children: React.ReactNode }) {
  const [items, setItems] = React.useState<BreadcrumbItem[]>([]);
  const value = React.useMemo(() => ({ items, setItems }), [items]);
  return <BreadcrumbContext.Provider value={value}>{children}</BreadcrumbContext.Provider>;
}

/** Call from a page to populate the topbar's breadcrumb trail while that page is mounted. */
export function useBreadcrumbs(items: BreadcrumbItem[]) {
  const ctx = React.useContext(BreadcrumbContext);
  if (!ctx) throw new Error("useBreadcrumbs must be used within a BreadcrumbProvider");
  const { setItems } = ctx;
  const key = JSON.stringify(items);
  React.useEffect(() => {
    setItems(items);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, setItems]);
}

export function useBreadcrumbItems(): BreadcrumbItem[] {
  const ctx = React.useContext(BreadcrumbContext);
  if (!ctx) throw new Error("useBreadcrumbItems must be used within a BreadcrumbProvider");
  return ctx.items;
}
