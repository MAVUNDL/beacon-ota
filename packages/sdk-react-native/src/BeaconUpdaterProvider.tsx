/**
 * `<BeaconUpdaterProvider>` + `useBeaconUpdate()` — a reactive, opinionated convenience layer on
 * top of the imperative `BeaconUpdater` singleton (`BeaconUpdater.ts`).
 *
 * WHY THIS EXISTS: every consumer of the imperative API (`checkForUpdate`/`downloadUpdate`/
 * `applyUpdate`) ends up hand-rolling the exact same boilerplate — check on mount, check again
 * whenever the app returns to foreground, hold the result in `useState`, decide an `installMode`
 * from `isMandatory`, track download progress, and re-render when something changes. That
 * boilerplate was written by hand, from scratch, for this SDK's own end-to-end demo app (see the
 * root README's "Verified end-to-end" section) — this file is that same logic, generalized into
 * the SDK itself instead of left as homework for every host app. It intentionally mirrors the
 * shape of the hook-based update APIs other OTA SDKs in this space expose (a `useXUpdate()` hook
 * returning reactive state plus a couple of action functions), because that shape is what a
 * React app actually wants: state to render, not just promises to await.
 *
 * HONESTY NOTE: written against real React/React Native APIs (`AppState`, `Context`, hooks) and
 * typechecked against this package's real `react`/`react-native` devDependencies, but — like the
 * rest of this SDK's JS layer — has not been exercised inside a real linked app the way
 * `BeaconUpdater.ts`'s core methods have (see the package README's "What's verified" section).
 * The underlying calls it makes (`checkForUpdate`, `downloadUpdate`, `applyUpdate`, `restartApp`)
 * ARE independently live-verified; what's new and untested here is purely the orchestration
 * (the `AppState` wiring and state machine below).
 */
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { AppState } from "react-native";
import type { AppStateStatus } from "react-native";

import { BeaconUpdater } from "./BeaconUpdater";
import type { CurrentVersionInfo, DownloadedUpdate, DownloadProgress, InstallMode, UpdateInfo } from "./types";

export type BeaconUpdateStatus =
  | "idle"
  | "checking"
  | "downloading"
  | "applying"
  | "upToDate"
  | "restartRequired"
  | "error";

export interface BeaconUpdateState {
  /** Coarse state machine for driving a UI — see `BeaconUpdateStatus`. */
  status: BeaconUpdateStatus;
  /** The bundle currently running — same shape as `BeaconUpdater.getCurrentVersion()`, refreshed
   *  after every apply (subject to the same on-disk-vs-in-memory caveat documented there: it will
   *  keep reporting the pre-update label until an actual restart happens for
   *  `"on_next_restart"`/`"on_next_resume"`). */
  current: CurrentVersionInfo;
  /** The update most recently found by `checkForUpdate()`, or `null` once handled/dismissed.
   *  Still populated (not cleared) after a successful non-immediate apply, specifically so a
   *  "What's new" banner can keep showing its `releaseNotes`/`author` until the user restarts. */
  pending: UpdateInfo | null;
  /** Non-null while `downloadUpdate()`'s progress callback is firing. */
  progress: DownloadProgress | null;
  /** True once a non-mandatory update has been staged (`"on_next_restart"`/`"on_next_resume"`)
   *  but not yet applied by an actual restart — the signal for a "Restart to update" banner whose
   *  button calls `restartNow()`. Always `false` immediately after an `"immediate"` apply, since
   *  the process restarts on its own before this state would ever be observed. */
  isRestartRequired: boolean;
  /** Set on the most recent failed check/download/apply; cleared at the start of the next attempt. */
  error: Error | null;
  /** Manually trigger a check (also called automatically on mount and on every foreground
   *  transition, unless `checkOnForeground={false}`). Returns the update found, if any. */
  checkNow: () => Promise<UpdateInfo | null>;
  /**
   * Downloads and applies a specific update (defaults to `pending`). `installMode` defaults to
   * `resolveInstallMode(update)` (itself defaulting to `isMandatory ? "immediate" : "on_next_restart"`
   * — see `BeaconUpdaterProviderProps`). Only needed when `autoDownload={false}`; with the default
   * `autoDownload={true}` this already ran automatically by the time `pending` became non-null.
   */
  applyNow: (update?: UpdateInfo, installMode?: InstallMode) => Promise<void>;
  /** Restarts the app now to boot from whatever was staged — see `BeaconUpdater.restartApp()`. */
  restartNow: () => Promise<void>;
}

const BeaconUpdaterContext = createContext<BeaconUpdateState | null>(null);

export interface BeaconUpdaterProviderProps {
  children: React.ReactNode;
  /**
   * Check for updates on mount and every time the app returns to foreground from background.
   * Default `true`. Set `false` to drive everything via manual `checkNow()` calls instead (e.g. a
   * "Check for updates" settings-screen button, with no automatic behavior).
   */
  checkOnForeground?: boolean;
  /**
   * As soon as `checkNow()` finds an update, immediately `downloadUpdate()` + `applyUpdate()` it.
   * Default `true`. Set `false` to only populate `pending` and let the host app decide when (or
   * whether) to call `applyNow()` — e.g. to ask the user first, or only download on Wi-Fi.
   */
  autoDownload?: boolean;
  /**
   * Chooses `installMode` per update. Default: `isMandatory ? "immediate" : "on_next_restart"` —
   * mandatory updates are enforced with a real restart (see the SDK README's "isMandatory
   * enforcement" section); optional ones stage silently and wait for a real restart, automatic or
   * user-triggered via `restartNow()`.
   */
  resolveInstallMode?: (update: UpdateInfo) => InstallMode;
  /** Skip the automatic `BeaconUpdater.notifyAppReady()` call on mount — set `true` only if the
   *  host app already calls it itself elsewhere (calling it twice is harmless but redundant). */
  skipNotifyAppReady?: boolean;
  /** Fired for a failed check/download/apply/notifyAppReady, in addition to setting `error`. */
  onError?: (error: unknown, stage: "check" | "download" | "apply" | "notifyAppReady" | "restart") => void;
}

function defaultResolveInstallMode(update: UpdateInfo): InstallMode {
  return update.isMandatory ? "immediate" : "on_next_restart";
}

export function BeaconUpdaterProvider(props: BeaconUpdaterProviderProps): React.JSX.Element {
  const {
    children,
    checkOnForeground = true,
    autoDownload = true,
    resolveInstallMode = defaultResolveInstallMode,
    skipNotifyAppReady = false,
    onError,
  } = props;

  const [status, setStatus] = useState<BeaconUpdateStatus>("idle");
  const [current, setCurrent] = useState<CurrentVersionInfo>(() => BeaconUpdater.getCurrentVersion());
  const [pending, setPending] = useState<UpdateInfo | null>(null);
  const [progress, setProgress] = useState<DownloadProgress | null>(null);
  const [isRestartRequired, setIsRestartRequired] = useState(false);
  const [error, setError] = useState<Error | null>(null);

  // Guards against overlapping checks (e.g. rapid foreground/background flapping) and against
  // setState firing after unmount (the AppState subscription is torn down in the cleanup below,
  // but an in-flight check/download/apply promise from just before unmount could still resolve).
  const isMountedRef = useRef(true);
  const checkInFlightRef = useRef(false);
  const appStateRef = useRef<AppStateStatus>(AppState.currentState);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const reportError = useCallback(
    (err: unknown, stage: "check" | "download" | "apply" | "notifyAppReady" | "restart") => {
      const asError = err instanceof Error ? err : new Error(String(err));
      if (isMountedRef.current) setError(asError);
      onError?.(err, stage);
    },
    [onError],
  );

  const applyUpdate = useCallback(
    async (update: UpdateInfo, installMode: InstallMode) => {
      if (isMountedRef.current) {
        setStatus("downloading");
        setError(null);
      }
      let downloaded: DownloadedUpdate;
      try {
        downloaded = await BeaconUpdater.downloadUpdate(update, (p) => {
          if (isMountedRef.current) setProgress(p);
        });
      } catch (err) {
        if (isMountedRef.current) {
          setProgress(null);
          setStatus("error");
        }
        reportError(err, "download");
        return;
      }
      if (isMountedRef.current) {
        setProgress(null);
        setStatus("applying");
      }
      try {
        await BeaconUpdater.applyUpdate(downloaded, { installMode });
      } catch (err) {
        if (isMountedRef.current) setStatus("error");
        reportError(err, "apply");
        return;
      }
      if (!isMountedRef.current) return;
      // For "immediate", the native side is already tearing the process down (see
      // BeaconUpdaterModule.kt#restartProcess) — nothing below will be observed for long, but
      // setting it correctly anyway costs nothing and keeps this function honest for any future
      // caller (e.g. a test) that isn't actually running inside the real app process.
      if (installMode === "immediate") {
        setStatus("idle");
        setIsRestartRequired(false);
      } else {
        setStatus("restartRequired");
        setIsRestartRequired(true);
      }
    },
    [reportError],
  );

  const checkNow = useCallback(async (): Promise<UpdateInfo | null> => {
    if (checkInFlightRef.current) return null;
    checkInFlightRef.current = true;
    if (isMountedRef.current) {
      setStatus("checking");
      setError(null);
    }
    try {
      const update = await BeaconUpdater.checkForUpdate();
      if (!isMountedRef.current) return update;

      setCurrent(BeaconUpdater.getCurrentVersion());
      if (!update) {
        setStatus("upToDate");
        setPending(null);
        return null;
      }
      setPending(update);
      if (autoDownload) {
        await applyUpdate(update, resolveInstallMode(update));
      } else {
        setStatus("idle");
      }
      return update;
    } catch (err) {
      if (isMountedRef.current) setStatus("error");
      reportError(err, "check");
      return null;
    } finally {
      checkInFlightRef.current = false;
    }
  }, [autoDownload, applyUpdate, resolveInstallMode, reportError]);

  const applyNow = useCallback(
    async (update?: UpdateInfo, installMode?: InstallMode) => {
      const target = update ?? pending;
      if (!target) return;
      await applyUpdate(target, installMode ?? resolveInstallMode(target));
    },
    [pending, applyUpdate, resolveInstallMode],
  );

  const restartNow = useCallback(async () => {
    try {
      await BeaconUpdater.restartApp();
    } catch (err) {
      reportError(err, "restart");
    }
  }, [reportError]);

  // Mount: ack the boot (unless the host already does), then run the first check.
  useEffect(() => {
    (async () => {
      if (!skipNotifyAppReady) {
        try {
          await BeaconUpdater.notifyAppReady();
        } catch (err) {
          reportError(err, "notifyAppReady");
        }
      }
      if (checkOnForeground) {
        void checkNow();
      }
      // eslint-disable-next-line no-empty
    })();
    // Intentionally run once on mount only — checkOnForeground's ongoing behavior is the AppState
    // subscription below, not a dependency-driven re-run of this effect.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Foreground transitions: only fire on an actual background/inactive -> active edge, not on
  // every AppState event (e.g. active -> active isn't a real transition) and not redundantly at
  // mount (already covered by the effect above).
  useEffect(() => {
    if (!checkOnForeground) return;
    const subscription = AppState.addEventListener("change", (nextState) => {
      const prevState = appStateRef.current;
      appStateRef.current = nextState;
      if (/inactive|background/.test(prevState) && nextState === "active") {
        void checkNow();
      }
    });
    return () => subscription.remove();
  }, [checkOnForeground, checkNow]);

  const value = useMemo<BeaconUpdateState>(
    () => ({
      status,
      current,
      pending,
      progress,
      isRestartRequired,
      error,
      checkNow,
      applyNow,
      restartNow,
    }),
    [status, current, pending, progress, isRestartRequired, error, checkNow, applyNow, restartNow],
  );

  return <BeaconUpdaterContext.Provider value={value}>{children}</BeaconUpdaterContext.Provider>;
}

/**
 * Reads the update state from the nearest ancestor `<BeaconUpdaterProvider>`. Throws if there
 * isn't one — this hook has nothing meaningful to return outside a Provider, and a silent
 * default (e.g. a permanently-idle stub) would hide a real setup mistake instead of surfacing it.
 */
export function useBeaconUpdate(): BeaconUpdateState {
  const ctx = useContext(BeaconUpdaterContext);
  if (!ctx) {
    throw new Error(
      "useBeaconUpdate() must be called within a <BeaconUpdaterProvider>. Wrap your app's root " +
        "component: <BeaconUpdaterProvider>{children}</BeaconUpdaterProvider>.",
    );
  }
  return ctx;
}
