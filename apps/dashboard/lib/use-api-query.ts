"use client";

import * as React from "react";
import { ApiError } from "@/lib/api";

type QueryState<T> = {
  data: T | undefined;
  error: ApiError | Error | null;
  isLoading: boolean;
  refetch: () => void;
};

/**
 * Minimal GET-request hook (no external cache library) shared by dashboard pages: tracks
 * loading/error state and exposes `refetch` for post-mutation refreshes. `deps` re-runs the
 * fetch whenever any dependency changes, mirroring `useEffect`'s dependency array.
 */
export function useApiQuery<T>(fetcher: () => Promise<T>, deps: React.DependencyList): QueryState<T> {
  const [data, setData] = React.useState<T | undefined>(undefined);
  const [error, setError] = React.useState<ApiError | Error | null>(null);
  const [isLoading, setIsLoading] = React.useState(true);
  const [tick, setTick] = React.useState(0);
  const fetcherRef = React.useRef(fetcher);
  fetcherRef.current = fetcher;

  React.useEffect(() => {
    let cancelled = false;
    setIsLoading(true);
    setError(null);
    fetcherRef
      .current()
      .then((result) => {
        if (!cancelled) setData(result);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err : new Error(String(err)));
      })
      .finally(() => {
        if (!cancelled) setIsLoading(false);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, tick]);

  const refetch = React.useCallback(() => setTick((t) => t + 1), []);

  return { data, error, isLoading, refetch };
}
