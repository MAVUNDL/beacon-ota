"use client";

import * as React from "react";
import { Loader2, RadioTower } from "lucide-react";

import { api } from "@/lib/api";
import { SetupWizard } from "@/components/setup-wizard";

/**
 * Gates the ENTIRE dashboard behind "is a Bundling DB connected yet" — not a page inside the app,
 * a replacement for it. A brand new install (or one whose connection stopped working) has no
 * apps/releases/devices to show regardless of what route the browser happens to be on, so this
 * checks once, at the top of the tree (see `providers.tsx`), before anything else renders.
 *
 * Deliberately independent of login state: an operator still needs to be able to sign up/log in
 * either way (that's System DB only, unaffected — see `packages/db/src/systemClient.ts`), so this
 * doesn't block on `useAuth()` at all, just on `/setup/status`.
 */
export function SetupGate({ children }: { children: React.ReactNode }) {
  const [configured, setConfigured] = React.useState<boolean | null>(null);

  const checkStatus = React.useCallback(() => {
    api.setup
      .status()
      .then((res) => setConfigured(res.configured))
      .catch(() => setConfigured(true)); // can't reach the API at all — let the rest of the app's own error states handle it, rather than getting stuck on this gate forever
  }, []);

  React.useEffect(() => {
    checkStatus();
  }, [checkStatus]);

  if (configured === null) {
    return (
      <div className="flex min-h-svh items-center justify-center gap-2 text-muted-foreground">
        <RadioTower className="size-5 animate-pulse" />
        <Loader2 className="size-4 animate-spin" />
      </div>
    );
  }

  if (!configured) {
    return <SetupWizard onConfigured={checkStatus} />;
  }

  return <>{children}</>;
}
