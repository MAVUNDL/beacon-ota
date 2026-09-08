/**
 * TurboModule spec for the native half of the SDK — see `ios/BeaconUpdater.swift` and
 * `android/.../BeaconUpdaterModule.kt` for the implementations, and the README's "Native bridge
 * contract" section for the full design rationale.
 *
 * Division of responsibility (why some things that *could* be native are deliberately not):
 *   - File I/O, streaming HTTP download, and the brotli-decompress + COPY/INSERT patch loop stay
 *     native — genuinely need native APIs/performance for multi-megabyte files.
 *   - Ed25519 signature verification is done in JS (`src/ed25519.ts`, via `@noble/curves`) — it's
 *     a single cheap operation on an already-in-memory buffer, so a native module adds ABI
 *     surface for no benefit. This is why `applyDiffPatch`/`applyFullBundle` below *stage* a
 *     reconstructed bundle and hand control back to JS for verification, rather than swapping it
 *     in directly — see `commitStagedBundle`/`discardStagedBundle`.
 *   - Device id generation/persistence and the boot-health flag/timer live natively because they
 *     must be readable before JS has necessarily run (crash-loop detection has to happen at
 *     native app launch, ahead of `notifyAppReady()` ever having a chance to fire).
 *
 * This follows RN New Architecture (TurboModules) codegen conventions: a `Spec` interface
 * extending `TurboModule`, restricted to serializable argument/return types, registered via
 * `TurboModuleRegistry.getEnforcing`. Under the classic bridge (old architecture) the exact same
 * JS call sites work unmodified — RN's interop layer maps `TurboModuleRegistry.getEnforcing` to
 * `NativeModules.BeaconUpdater` when the new architecture is disabled. See the native files for
 * the (non-codegen, `RCT_EXPORT_METHOD`/`@ReactMethod`-based) implementations, and their header
 * comments for exactly what a real New-Architecture codegen build additionally requires.
 */
import type { TurboModule } from "react-native";
import { TurboModuleRegistry } from "react-native";

/** Constants read once at module init — see `getConstants()` below. */
export interface BeaconUpdaterConstants {
  /** Release `label` of the bundle currently running. `0` means "the bundle shipped in the
   *  app binary — no OTA update has ever been applied". */
  currentBundleLabel: number;
  /** Native app version string (`CFBundleShortVersionString` / `versionName`). */
  appVersion: string;
  /**
   * Non-null only when the native side is *currently* running on a bundle that was applied but
   * not yet confirmed healthy (i.e. a `markBootSuccessful()`/`notifyAppReady()` ack from this
   * boot hasn't landed yet) — the absolute path of that pending bundle. Surfaced mostly for
   * host-app diagnostics/telemetry; the SDK doesn't require JS to do anything with it, the
   * native side's own boot-failure counter drives the actual rollback decision.
   */
  pendingBundlePath: string | null;
}

export interface DownloadFileResult {
  path: string;
  size: number;
}

export interface StagedBundleResult {
  /** Absolute path to the reconstructed *full* bundle, staged (not yet active). */
  stagedPath: string;
  size: number;
}

export interface Spec extends TurboModule {
  // ---------------------------------------------------------------------------------------
  // Constants
  // ---------------------------------------------------------------------------------------
  getConstants(): BeaconUpdaterConstants;

  /**
   * Live (never cached) read of `currentBundleLabel`. Unlike `getConstants()` above — which RN's
   * bridge evaluates exactly once, at module init, and never re-queries for the lifetime of the
   * JS instance, by design (that's the whole point of a "constants" export) — this always
   * re-reads the persisted value from disk.
   *
   * Added after a real bug found by live-testing `installMode: "on_next_restart"`: because that
   * mode deliberately does NOT restart the process (see `commitStagedBundle` below), the running
   * JS instance's cached `getConstants()` value keeps reporting the *pre-update* label even
   * though `currentBundleLabel` has already been bumped on disk. `checkForUpdate()` used to build
   * its request from `getConstants()`, so calling it a second time in the same session — before
   * the actual next restart — would report the release that was JUST staged as "available" all
   * over again, and the SDK would redundantly re-download and re-"apply" it (confirmed live:
   * happens on every repeat check, not just once). `checkForUpdate()` now calls this method
   * instead for the label it reports. `getConstants().currentBundleLabel` is left as-is for cheap
   * synchronous UI display — just be aware it can lag behind this method by design until the app
   * actually restarts.
   */
  getCurrentBundleLabel(): Promise<number>;

  // ---------------------------------------------------------------------------------------
  // Device id (only used when `BeaconUpdaterConfig.getDeviceId` is NOT supplied — see README
  // "Device id strategy"). Generates a random UUID on first call and persists it (iOS:
  // Keychain or `NSUserDefaults`; Android: `SharedPreferences`) so it survives app restarts
  // (though not reinstalls — that's an inherent property of any app-storage-backed id, and is
  // the same tradeoff `expo-application`/CodePush's own device id make).
  // ---------------------------------------------------------------------------------------
  getOrCreateDeviceId(): Promise<string>;

  // ---------------------------------------------------------------------------------------
  // Download
  // ---------------------------------------------------------------------------------------
  /**
   * Streams `url` to a native temp file (never loads the whole response into JS/bridge memory).
   * Emits `NativeEvents.DOWNLOAD_PROGRESS` (`{ requestId, bytesWritten, contentLength }`) on the
   * shared `NativeEventEmitter` as bytes arrive. `requestId` is caller-generated (a UUID is fine)
   * so multiple concurrent downloads' progress events can be told apart.
   */
  downloadFile(url: string, requestId: string): Promise<DownloadFileResult>;

  // ---------------------------------------------------------------------------------------
  // Patch application — see delta.ts's wire format docs. Both methods *stage* a full bundle at
  // a new temp path; neither touches the currently-active bundle. JS verifies the signature
  // over the staged bytes (reading them back via `readStagedBundle`) before calling
  // `commitStagedBundle`.
  // ---------------------------------------------------------------------------------------
  /**
   * Applies a Beacon Delta Format v1 patch (`patchFilePath`, as downloaded by `downloadFile`)
   * against the bundle currently active on device, reconstructing the full new bundle. Must
   * replicate `packages/core/src/delta.ts#applyBundlePatch` byte-for-byte: brotli-decompress,
   * verify the `BDF1` magic + declared old size against the actual current-bundle size, then
   * replay the COPY/INSERT op stream.
   */
  applyDiffPatch(patchFilePath: string): Promise<StagedBundleResult>;

  /** Stages a directly-downloaded full bundle (`isDiff: false`) at a new temp path — kept as a
   *  separate method (rather than JS just using the download path directly) so both code paths
   *  go through the same staging/commit/discard lifecycle uniformly. */
  applyFullBundle(bundleFilePath: string): Promise<StagedBundleResult>;

  /**
   * Reads back the full contents of a staged (or currently-active) bundle file as base64, so JS
   * can run `@noble/curves` Ed25519 verification over the exact bytes. NOTE: for very large
   * bundles a base64 round-trip over the bridge is not the most efficient possible design (a
   * future iteration could move verification to chunked/streaming or expose a native digest);
   * documented as a known tradeoff in the README rather than solved here, since JS-side
   * verification was the explicit design choice for this SDK.
   */
  readStagedBundle(stagedPath: string): Promise<string>;

  /**
   * Swaps `stagedPath` in as the active bundle, updates persisted `currentBundleLabel`, and
   * arms the boot-health flag (see `BOOT_FAILURE_THRESHOLD` in constants.ts) with the *previous*
   * bundle recorded as the last-known-good fallback. Then, per `installMode`:
   *   - `"immediate"`: triggers an app reload right away (JS execution ends here).
   *   - `"on_next_restart"`: does nothing further — picked up on the next cold start.
   *   - `"on_next_resume"`: registers a one-shot foreground-resume listener that reloads on the
   *     next `AppState` transition to `"active"`.
   *
   * `releaseId` is persisted alongside the boot-health flag (not just `label`) purely so that
   * *if* a later launch trips the boot-failure threshold and auto-reverts, the queued
   * `crash_detected` report (see `getPendingCrashReport`) can carry the right `releaseId` —
   * `ReportStatusRequestSchema` requires it and the label alone isn't enough to recover it.
   *
   * For `"on_next_restart"`/`"on_next_resume"`, "does nothing further" describes the *bundle
   * file* — it's genuinely already swapped in and will boot correctly next time. It does NOT mean
   * the rest of the app can treat the update as applied yet: the current JS instance keeps running
   * the old code, and `getConstants()`'s cached `currentBundleLabel` keeps reporting the old label
   * for the rest of this session (see `getCurrentBundleLabel()` above for why, and why
   * `checkForUpdate()` doesn't make this mistake).
   */
  commitStagedBundle(stagedPath: string, releaseId: string, label: number, installMode: string): Promise<void>;

  /** Deletes a staged bundle file without ever making it active — used when JS-side signature
   *  verification fails. The previously-active bundle is untouched. */
  discardStagedBundle(stagedPath: string): Promise<void>;

  /**
   * Standalone, callable-anytime restart — the same mechanism `commitStagedBundle`'s
   * `"immediate"` branch triggers automatically, exposed on its own. For a bundle already staged
   * with `installMode: "on_next_restart"`/`"on_next_resume"`, the file swap already happened at
   * commit time; this just triggers the restart that makes it live, without re-downloading or
   * re-verifying anything. Lets a host app defer "when to actually restart" to later — e.g. a
   * custom "Update ready" banner whose button calls this — instead of deciding it up front at
   * `applyUpdate()` time. Verified live on Android (a real process restart — see
   * `BeaconUpdaterModule.kt#restartProcess`'s doc for why a process restart and not
   * `ReactHost.reload()`); iOS declares the same method but its underlying reload is still the
   * same open `TODO(project-specific)` as `commitStagedBundle`'s `"immediate"` case there.
   */
  restartApp(): Promise<void>;

  // ---------------------------------------------------------------------------------------
  // Crash-aware rollback — see README "Crash-aware rollback contract" for the full native-side
  // state machine. These are the JS-visible edges of it.
  // ---------------------------------------------------------------------------------------
  /** Called by `BeaconUpdater.notifyAppReady()` once the host app's root component has rendered
   *  healthily for `bootAckDelayMs`. Clears the pending boot-health flag. */
  markBootSuccessful(): Promise<void>;

  /** Forces an immediate revert to the last-known-good bundle. Exposed for completeness /
   *  host-triggered manual recovery; the automatic path lives entirely native-side (evaluated at
   *  next launch, ahead of JS), so `BeaconUpdater` does not normally need to call this itself. */
  revertToLastGoodBundle(): Promise<void>;

  /**
   * Non-destructively reads the crash report the native side queued the last time it performed
   * an automatic revert (native persists this to disk *before* attempting to notify JS, since
   * that revert may itself have happened because JS never got a chance to run at all). Returns
   * `null` if there is nothing pending. JS calls this once at `configure()` time and, only after
   * successfully POSTing `crash_detected` to `/report-status`, calls `clearPendingCrashReport()`
   * — this "peek, act, then clear" ordering is what makes the queue-and-flush-when-online
   * behavior safe to retry after a failed network call.
   */
  getPendingCrashReport(): Promise<{ releaseId: string; label: number; occurredAt: number } | null>;

  /** Clears the crash report returned by `getPendingCrashReport()` — call only after it has been
   *  durably reported. */
  clearPendingCrashReport(): Promise<void>;

  // ---------------------------------------------------------------------------------------
  // Required by every TurboModule that emits events via `NativeEventEmitter`.
  // ---------------------------------------------------------------------------------------
  addListener(eventName: string): void;
  removeListeners(count: number): void;
}

export default TurboModuleRegistry.getEnforcing<Spec>("BeaconUpdater");
