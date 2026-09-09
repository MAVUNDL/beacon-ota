"use client";

import * as React from "react";
import { ThemeProvider } from "next-themes";

import { AuthProvider } from "@/lib/auth-context";
import { SetupGate } from "@/components/setup-gate";
import { Toaster } from "@/components/ui/sonner";

export function Providers({ children }: { children: React.ReactNode }) {
  return (
    <ThemeProvider attribute="class" defaultTheme="dark" enableSystem disableTransitionOnChange>
      <SetupGate>
        <AuthProvider>
          {children}
          <Toaster />
        </AuthProvider>
      </SetupGate>
    </ThemeProvider>
  );
}
