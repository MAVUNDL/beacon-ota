"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { api, ApiError, AUTH_TOKEN_STORAGE_KEY, type AuthUser } from "@/lib/api";

/**
 * Auth storage tradeoff: a real production app would want the JWT in an httpOnly cookie set
 * by the server, so client-side JS (and any injected script from an XSS bug) can never read
 * it. That requires the dashboard's own server to proxy auth and set cookies — out of scope
 * for a client that talks straight to the Hono API over `fetch`. We use localStorage + this
 * React context instead: simpler to wire up, works identically from any origin the API is
 * reachable from, but is readable by any script running on the page. Acceptable for a
 * self-hosted internal tool; revisit if the dashboard ever embeds third-party scripts.
 */

type AuthContextValue = {
  user: AuthUser | null;
  orgId: string | null;
  token: string | null;
  isLoading: boolean;
  login: (email: string, password: string) => Promise<void>;
  signup: (body: { orgName: string; name: string; email: string; password: string }) => Promise<void>;
  logout: () => void;
};

const AuthContext = React.createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const [token, setToken] = React.useState<string | null>(null);
  const [user, setUser] = React.useState<AuthUser | null>(null);
  const [orgId, setOrgId] = React.useState<string | null>(null);
  const [isLoading, setIsLoading] = React.useState(true);

  React.useEffect(() => {
    let stored: string | null = null;
    try {
      stored = window.localStorage.getItem(AUTH_TOKEN_STORAGE_KEY);
    } catch {
      // localStorage unavailable (private browsing, etc.) — fall through to logged-out state.
    }
    if (!stored) {
      setIsLoading(false);
      return;
    }
    setToken(stored);
    api.auth
      .me()
      .then((me) => {
        setUser(me);
        setOrgId(me.orgId);
      })
      .catch(() => {
        try {
          window.localStorage.removeItem(AUTH_TOKEN_STORAGE_KEY);
        } catch {
          /* noop */
        }
        setToken(null);
      })
      .finally(() => setIsLoading(false));
  }, []);

  const persistSession = React.useCallback((nextToken: string, nextUser: AuthUser, nextOrgId?: string) => {
    try {
      window.localStorage.setItem(AUTH_TOKEN_STORAGE_KEY, nextToken);
    } catch {
      /* noop */
    }
    setToken(nextToken);
    setUser(nextUser);
    if (nextOrgId) setOrgId(nextOrgId);
  }, []);

  const login = React.useCallback(
    async (email: string, password: string) => {
      const { token: t, user: u } = await api.auth.login({ email, password });
      persistSession(t, u);
      const me = await api.auth.me();
      setOrgId(me.orgId);
      router.push("/");
    },
    [persistSession, router],
  );

  const signup = React.useCallback(
    async (body: { orgName: string; name: string; email: string; password: string }) => {
      const { token: t, user: u, org } = await api.auth.signup(body);
      persistSession(t, u, org.id);
      router.push("/");
    },
    [persistSession, router],
  );

  const logout = React.useCallback(() => {
    try {
      window.localStorage.removeItem(AUTH_TOKEN_STORAGE_KEY);
    } catch {
      /* noop */
    }
    setToken(null);
    setUser(null);
    setOrgId(null);
    router.push("/login");
  }, [router]);

  const value = React.useMemo(
    () => ({ user, orgId, token, isLoading, login, signup, logout }),
    [user, orgId, token, isLoading, login, signup, logout],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = React.useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used within an AuthProvider");
  return ctx;
}

export { ApiError };
