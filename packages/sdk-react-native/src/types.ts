/**
 * All cross-package wire shapes come from `@beacon/shared` (the single source of truth — see
 * SPEC.md). We never redeclare `CheckForUpdateRequest`/`Response`, `ReportStatusRequest`, the
 * `DeploymentEventType` enum, or `InstallMode` here — only SDK-local types that don't exist
 * anywhere else in the monorepo.
 */
import type {
  CheckForUpdateResponse,
  DeploymentEventType,
  InstallMode,
  Platform as BeaconPlatform,
} from "@beacon/shared";

// Re-export the shared types/enums verbatim so SDK consumers can `import type { ... } from
// "@beacon/sdk-react-native"` without also depending on `@beacon/shared` directly.
export type {
  CheckForUpdateRequest,
  CheckForUpdateResponse,
  ReportStatusRequest,
  DeploymentEventType,
  InstallMode,
  Platform,
  QaPreviewSession,
  QaPreviewListRequest,
  QaPreviewListResponse,
  QaPreviewFetchRequest,
  QaPreviewFetchResponse,
  QaPreviewFeedbackRequest,
  QaPreviewFeedbackResponse,
} from "@beacon/shared";
export { DeploymentEventTypeEnum, InstallModeEnum, PlatformEnum, QaSessionStatusEnum } from "@beacon/shared";

/**
 * The non-null `release` half of `CheckForUpdateResponse` — what `checkForUpdate()` resolves to
 * when an update is available. Shape is identical to `packages/server/src/routes/deviceApi.ts`'s
 * response, so this is a structural alias, not a redeclaration.
 */
export type UpdateInfo = NonNullable<CheckForUpdateResponse["release"]>;

/** Result of `downloadUpdate()` — the update metadata plus where the native side put the file. */
export interface DownloadedUpdate {
  update: UpdateInfo;
  /** Absolute path (native filesystem) to the downloaded file — a diff patch or a full bundle,
   *  per `update.isDiff`. This is a *staging* path; nothing has been applied yet. */
  localFilePath: string;
  /** Bytes actually written to disk, reported by the native downloader (should equal `update.size`). */
  downloadedSize: number;
}

export interface DownloadProgress {
  bytesWritten: number;
  contentLength: number;
  /** `bytesWritten / contentLength`, or `-1` if the server didn't send a Content-Length. */
  fraction: number;
}

export type ProgressCallback = (progress: DownloadProgress) => void;

/** Options for `applyUpdate()`. */
export interface ApplyUpdateOptions {
  installMode: InstallMode;
}

export interface CurrentVersionInfo {
  /** Monotonic per-channel release label of the bundle currently running. 0 = the bundle that
   *  shipped inside the app binary (no OTA update has ever been applied yet). */
  label: number;
  /** Native app version string (e.g. from `Info.plist` / `build.gradle`), NOT the bundle label. */
  appVersion: string;
}

/**
 * Injected device-id resolver, for hosts that already persist a stable device id themselves
 * (e.g. via `@react-native-async-storage/async-storage`, MMKV, or their own analytics SDK).
 * When omitted, `BeaconUpdater` asks the native module to generate-and-persist one itself —
 * see the "Device id strategy" section of the README.
 */
export type GetDeviceId = () => Promise<string>;

export interface BeaconUpdaterConfig {
  /** Base URL of the Beacon device API, e.g. `https://ota.example.com/api/v1` — NOT the
   *  dashboard API. `checkForUpdate`/`reportStatus` POST to `${apiUrl}/check-for-update` and
   *  `${apiUrl}/report-status`. */
  apiUrl: string;
  /** Device API key — sent as the `X-Beacon-Key` header on every request (see
   *  `packages/server/src/routes/auth.ts`'s `requireApiKey`). */
  apiKey: string;
  /** `apps.id` (uuid) this binary was built for. */
  appId: string;
  /** Channel name, e.g. `"production"` / `"staging"`. Must match a `channels.name` row. */
  channel: string;
  /**
   * Ed25519 public key, SPKI PEM (the counterpart of the org's signing keypair from
   * `beacon keygen` / `packages/core/src/signing.ts`). Every downloaded bundle's signature is
   * verified against this key, in JS, before it is ever swapped in — see `src/ed25519.ts`.
   */
  publicKeyPem: string;
  /** Override the device-id strategy — see {@link GetDeviceId}. */
  getDeviceId?: GetDeviceId;
  /** Optional platform override; defaults to the native module's `Platform.OS`. */
  platform?: BeaconPlatform;
  /** Optional hook for wiring SDK-internal debug logs into the host app's own logger. */
  onLogEvent?: (message: string, meta?: Record<string, unknown>) => void;
  /**
   * ms of healthy JS render time required after an applied update before the app is considered
   * "booted successfully" — see `notifyAppReady()`. Defaults to `AUTO_ROLLBACK_BOOT_ACK_DELAY_MS`.
   * Kept configurable because a host app with a slow initial render (e.g. heavy hydration) may
   * want more headroom than the default before the SDK's own ack timer fires.
   */
  bootAckDelayMs?: number;
}

/** A crash report the native module queued while offline — see `flushPendingCrashReport()`. */
export interface PendingCrashReport {
  releaseId: string;
  label: number;
  /** epoch ms when the native side detected the failed-boot loop. */
  occurredAt: number;
}
