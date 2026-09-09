import { NativeEventEmitter, Platform } from "react-native";
import type { EventSubscription } from "react-native";
import type { Platform as BeaconPlatform, CheckForUpdateRequest, QaPreviewSession, ReportStatusRequest } from "@beacon/shared";

import BeaconUpdaterNative from "./NativeBeaconUpdater";
import {
  checkForUpdate as apiCheckForUpdate,
  fetchQaPreview as apiFetchQaPreview,
  listQaPreviews as apiListQaPreviews,
  reportStatus as apiReportStatus,
  submitQaFeedback as apiSubmitQaFeedback,
} from "./api";
import { verifyBundleSignature } from "./ed25519";
import { base64ToBytes } from "./base64";
import { AUTO_ROLLBACK_BOOT_ACK_DELAY_MS, NativeEvents } from "./constants";
import type {
  ApplyUpdateOptions,
  BeaconUpdaterConfig,
  CurrentVersionInfo,
  DownloadedUpdate,
  PendingCrashReport,
  ProgressCallback,
  UpdateInfo,
} from "./types";

/**
 * Public API surface. A module-level singleton (`export const BeaconUpdater`) rather than a
 * class hosts are expected to instantiate — matches the ergonomics of CodePush/Expo Updates:
 * `import { BeaconUpdater } from "@beacon/sdk-react-native"; BeaconUpdater.configure(...)`.
 * There is exactly one native update pipeline per app process, so a singleton is the honest
 * shape rather than pretending multiple independent instances make sense.
 */
class BeaconUpdaterClient {
  private config: BeaconUpdaterConfig | null = null;
  private deviceIdPromise: Promise<string> | null = null;
  private emitter: NativeEventEmitter | null = null;

  /**
   * Call once at app boot (e.g. top of `index.js`, before `AppRegistry.registerComponent`).
   * Also kicks off (fire-and-forget) a check for a native-queued crash report from a previous
   * auto-rollback — see `flushPendingCrashReport()`.
   */
  configure(config: BeaconUpdaterConfig): void {
    this.config = config;
    this.deviceIdPromise = null; // in case configure() is called again with a different override
    void this.flushPendingCrashReport();
  }

  private ensureConfigured(): BeaconUpdaterConfig {
    if (!this.config) {
      throw new Error("BeaconUpdater: configure() must be called before any other BeaconUpdater method.");
    }
    return this.config;
  }

  private async resolveDeviceId(): Promise<string> {
    const config = this.ensureConfigured();
    if (!this.deviceIdPromise) {
      // See README "Device id strategy": either the host injects `getDeviceId`, or we fall back
      // to a native-generated-and-persisted UUID. Cached for the lifetime of this JS instance so
      // repeated calls (checkForUpdate -> downloadUpdate -> applyUpdate all want it) don't each
      // re-read native storage / re-invoke the host's own resolver.
      this.deviceIdPromise = config.getDeviceId ? config.getDeviceId() : BeaconUpdaterNative.getOrCreateDeviceId();
    }
    return this.deviceIdPromise;
  }

  private getEmitter(): NativeEventEmitter {
    if (!this.emitter) {
      // NativeEventEmitter's constructor only requires `addListener`/`removeListeners` on the
      // passed module, which the TurboModule `Spec` declares — cast bridges the (structurally
      // compatible but nominally distinct) `TurboModule` and `NativeModule` types.
      this.emitter = new NativeEventEmitter(
        BeaconUpdaterNative as unknown as ConstructorParameters<typeof NativeEventEmitter>[0],
      );
    }
    return this.emitter;
  }

  private log(message: string, meta?: Record<string, unknown>): void {
    this.config?.onLogEvent?.(message, meta);
  }

  /**
   * Reads the running bundle's label + the native app version — never makes a network call.
   *
   * CAVEAT (found via live testing, not merely reasoned about): `currentBundleLabel` here comes
   * from `getConstants()`, which RN's bridge evaluates once at module init and never re-queries.
   * That's correct for `appVersion` (genuinely fixed for the process's lifetime) but means the
   * `label` half of this can lag reality: after `applyUpdate()` with `installMode:
   * "on_next_restart"`/`"on_next_resume"`, the label on disk has already changed but this method
   * keeps returning the pre-update value until the app actually restarts (those install modes
   * deliberately don't restart it themselves). Fine for a cheap "what am I currently running"
   * display, but do NOT use it to decide "did my update apply yet" within the same session —
   * `checkForUpdate()` below does not make that mistake internally, for exactly this reason.
   */
  getCurrentVersion(): CurrentVersionInfo {
    const constants = BeaconUpdaterNative.getConstants();
    return { label: constants.currentBundleLabel, appVersion: constants.appVersion };
  }

  /**
   * POSTs `${apiUrl}/check-for-update` with the shape `CheckForUpdateRequestSchema` expects.
   * Resolves `null` when the server says no update is available (`updateAvailable: false`) —
   * never rejects for "no update", only for actual request failures (bad config, network error,
   * non-2xx response, or a response that fails `CheckForUpdateResponseSchema` validation).
   *
   * Deliberately does NOT build `currentLabel` from `getCurrentVersion()` — see that method's
   * caveat above. A real bug was found live by exercising `installMode: "on_next_restart"` twice
   * in one session: with the cached label, the second `checkForUpdate()` call reported the
   * release that had *just* been staged as newly "available" all over again, and the SDK
   * redundantly re-downloaded and re-applied it. `getCurrentBundleLabel()` always re-reads the
   * persisted value, so a device that has staged-but-not-yet-restarted correctly keeps reporting
   * its true current label until it actually is one.
   */
  async checkForUpdate(): Promise<UpdateInfo | null> {
    const config = this.ensureConfigured();
    const deviceId = await this.resolveDeviceId();
    const currentAppVersion = this.getCurrentVersion().appVersion;
    const currentLabel = await BeaconUpdaterNative.getCurrentBundleLabel();
    const platform: BeaconPlatform = config.platform ?? (Platform.OS === "ios" ? "ios" : "android");

    const requestBody: CheckForUpdateRequest = {
      appId: config.appId,
      channel: config.channel,
      currentVersion: currentAppVersion,
      currentLabel,
      deviceId,
      platform,
      osVersion: typeof Platform.Version === "string" ? Platform.Version : String(Platform.Version),
    };

    const response = await apiCheckForUpdate({ apiUrl: config.apiUrl, apiKey: config.apiKey }, requestBody);
    this.log("checkForUpdate", { updateAvailable: response.updateAvailable, label: response.release?.label });
    return response.updateAvailable ? response.release : null;
  }

  /**
   * QA version-switcher — see `packages/server/src/routes/qaPreview.ts`'s doc comment for the full
   * mechanism. Lists every release this device has actually been invited to preview (an operator
   * created a `qa_test_sessions` row for it from the dashboard's Test Lab tab, or `POST
   * /releases/:id/qa-sessions`) — never every release in the app; there is no such "list everything"
   * capability anywhere in Beacon's device-facing API, by design. `BeaconQaSwitcherModal` (this
   * package's ready-made UI for this) calls this to populate its list; a host app building its own
   * UI instead can call it directly the same way.
   */
  async listQaPreviews(): Promise<QaPreviewSession[]> {
    const config = this.ensureConfigured();
    const deviceId = await this.resolveDeviceId();
    const { sessions } = await apiListQaPreviews(
      { apiUrl: config.apiUrl, apiKey: config.apiKey },
      { appId: config.appId, deviceId },
    );
    return sessions;
  }

  /**
   * Fetches the exact release named by `releaseId`, bypassing its `rolloutPercentage` and its
   * channel/label progression entirely — the server only allows this at all because this device has
   * a real preview invitation for it (`listQaPreviews()` above), independent of what channel this
   * app is even configured for. Resolves an `UpdateInfo` identical in shape to what `checkForUpdate`
   * returns, so it plugs straight into the existing `downloadUpdate()`/`applyUpdate()` pair — a QA
   * preview is not a separate download/apply pipeline, just a different way to pick which release.
   */
  async fetchQaPreview(releaseId: string): Promise<UpdateInfo> {
    const config = this.ensureConfigured();
    const deviceId = await this.resolveDeviceId();
    const { release } = await apiFetchQaPreview(
      { apiUrl: config.apiUrl, apiKey: config.apiKey },
      { appId: config.appId, deviceId, releaseId },
    );
    return release;
  }

  /**
   * Records this tester's own pass/fail verdict on a preview session — the same
   * `qa_test_sessions.status`/`.feedback` an operator can already set from the dashboard's Test Lab
   * tab (`PATCH /qa-sessions/:id`), settable here by the tester themselves instead, from the device
   * that actually ran the build. Scoped to sessions genuinely belonging to this device — see
   * `qaPreview.ts`'s feedback route for why a device can never touch another device's session.
   */
  async submitQaFeedback(sessionId: string, status: "passed" | "failed", feedback?: string): Promise<void> {
    const config = this.ensureConfigured();
    const deviceId = await this.resolveDeviceId();
    await apiSubmitQaFeedback(
      { apiUrl: config.apiUrl, apiKey: config.apiKey },
      { appId: config.appId, deviceId, sessionId, status, feedback },
    );
  }

  /**
   * Streams `update.downloadUrl` to a native temp file. `onProgress` (if given) fires for every
   * `NativeEvents.DOWNLOAD_PROGRESS` event carrying this download's `requestId` — other
   * concurrent downloads' events are filtered out. Reports `download_start` before the transfer
   * begins and `download_complete`/`download_failed` after, per the SPEC's event contract; a
   * failure to report status is logged, not thrown (see `reportStatusSafe`).
   */
  async downloadUpdate(update: UpdateInfo, onProgress?: ProgressCallback): Promise<DownloadedUpdate> {
    const deviceId = await this.resolveDeviceId();
    const requestId = generateRequestId();

    let subscription: EventSubscription | null = null;
    if (onProgress) {
      const listener = (event: { requestId: string; bytesWritten: number; contentLength: number }) => {
        if (event.requestId !== requestId) return;
        const fraction = event.contentLength > 0 ? event.bytesWritten / event.contentLength : -1;
        onProgress({ bytesWritten: event.bytesWritten, contentLength: event.contentLength, fraction });
      };
      // `NativeEventEmitter#addListener`'s parameter type has tightened across RN versions (this
      // package's peerDependency range is ">=0.73.0"); RN 0.87's typings want
      // `(...args: readonly Object[]) => unknown`, which a concretely-typed listener can never
      // satisfy structurally. The cast is safe: this event's real payload shape is fixed by what
      // the native module actually emits (see BeaconUpdaterModule.kt/BeaconUpdater.swift's
      // `emitProgress`), not by whatever a given RN version's ambient types claim. Found by
      // typechecking against a real RN 0.87 app, not assumed.
      subscription = this.getEmitter().addListener(NativeEvents.DOWNLOAD_PROGRESS, listener as never);
    }

    await this.reportStatusSafe({ deviceId, releaseId: update.id, event: "download_start" });

    try {
      const result = await BeaconUpdaterNative.downloadFile(update.downloadUrl, requestId);
      await this.reportStatusSafe({
        deviceId,
        releaseId: update.id,
        event: "download_complete",
        metadata: { size: result.size },
      });
      return { update, localFilePath: result.path, downloadedSize: result.size };
    } catch (err) {
      await this.reportStatusSafe({
        deviceId,
        releaseId: update.id,
        event: "download_failed",
        metadata: { error: String(err) },
      });
      throw err;
    } finally {
      subscription?.remove();
    }
  }

  /**
   * Applies a downloaded update. Native reconstructs the full bundle (patching against the
   * current bundle when `update.isDiff`) into a *staged* file; JS then verifies the Ed25519
   * signature over those exact staged bytes before ever calling `commitStagedBundle`. Any
   * failure — patch-apply error or signature mismatch — reports `apply_fail`, discards the
   * staged file, and leaves the currently-active bundle untouched; the promise rejects so the
   * host app can decide how to surface it (this SDK never silently swallows an apply failure).
   */
  async applyUpdate(downloaded: DownloadedUpdate, options: ApplyUpdateOptions): Promise<void> {
    const config = this.ensureConfigured();
    const deviceId = await this.resolveDeviceId();
    const { update, localFilePath } = downloaded;

    let staged: { stagedPath: string; size: number };
    try {
      staged = update.isDiff
        ? await BeaconUpdaterNative.applyDiffPatch(localFilePath)
        : await BeaconUpdaterNative.applyFullBundle(localFilePath);
    } catch (err) {
      await this.reportStatusSafe({
        deviceId,
        releaseId: update.id,
        event: "apply_fail",
        metadata: { stage: "patch_apply", error: String(err) },
      });
      throw err;
    }

    let verified = false;
    try {
      if (update.signature) {
        const base64Bundle = await BeaconUpdaterNative.readStagedBundle(staged.stagedPath);
        const bundleBytes = base64ToBytes(base64Bundle);
        verified = verifyBundleSignature(config.publicKeyPem, bundleBytes, update.signature);
      }
    } catch (err) {
      this.log("applyUpdate: signature verification threw", { error: String(err) });
      verified = false;
    }

    if (!verified) {
      await BeaconUpdaterNative.discardStagedBundle(staged.stagedPath).catch(() => undefined);
      await this.reportStatusSafe({
        deviceId,
        releaseId: update.id,
        event: "apply_fail",
        metadata: { stage: "signature_verify" },
      });
      throw new Error(
        `BeaconUpdater: signature verification failed for release ${update.id} (label ${update.label}) — ` +
          "refusing to apply. The currently-active bundle is untouched.",
      );
    }

    await BeaconUpdaterNative.commitStagedBundle(staged.stagedPath, update.id, update.label, options.installMode);
    await this.reportStatusSafe({
      deviceId,
      releaseId: update.id,
      event: "apply_success",
      metadata: { installMode: options.installMode },
    });
  }

  /**
   * Restarts the app right now to boot from whatever bundle is currently active on disk — the
   * same mechanism `applyUpdate({ installMode: "immediate" })` triggers automatically, exposed as
   * its own call. For an update staged earlier with `"on_next_restart"`/`"on_next_resume"`, the
   * bundle file was already swapped in at commit time; this just makes it live, with no
   * re-download or re-verification. Use it to decouple "when did I stage the update" from "when
   * should the user actually see it" — e.g. `useBeaconUpdate()`'s `isRestartRequired` flag paired
   * with a custom "Restart now" button that calls this.
   */
  async restartApp(): Promise<void> {
    await BeaconUpdaterNative.restartApp();
  }

  /**
   * Call once, from the host app's root component (e.g. inside a `useEffect(() => {
   * BeaconUpdater.notifyAppReady(); }, [])`), once it has mounted. Waits `bootAckDelayMs` (default
   * `AUTO_ROLLBACK_BOOT_ACK_DELAY_MS`) and then tells native the boot was healthy, clearing the
   * boot-failure counter that would otherwise eventually trigger an automatic rollback — see the
   * README's "Crash-aware rollback contract".
   */
  async notifyAppReady(): Promise<void> {
    const delay = this.config?.bootAckDelayMs ?? AUTO_ROLLBACK_BOOT_ACK_DELAY_MS;
    await new Promise<void>((resolve) => setTimeout(resolve, delay));
    await BeaconUpdaterNative.markBootSuccessful();
    this.log("notifyAppReady: boot marked successful");
  }

  /** Non-throwing wrapper — a failed status report must never break the calling flow. */
  private async reportStatusSafe(body: Omit<ReportStatusRequest, "appId">): Promise<void> {
    const config = this.ensureConfigured();
    try {
      await apiReportStatus({ apiUrl: config.apiUrl, apiKey: config.apiKey }, { appId: config.appId, ...body });
    } catch (err) {
      this.log("reportStatus failed", { event: body.event, error: String(err) });
    }
  }

  /**
   * Flushes a `crash_detected` report the native side queued after performing an automatic
   * revert (see `NativeBeaconUpdater.ts#getPendingCrashReport`). Called once, fire-and-forget,
   * from `configure()`. Safe to call again manually — e.g. from a `NetInfo` "back online"
   * handler — since it is a no-op whenever nothing is queued, and never throws.
   */
  async flushPendingCrashReport(): Promise<void> {
    const config = this.ensureConfigured();
    let pending: PendingCrashReport | null;
    try {
      pending = await BeaconUpdaterNative.getPendingCrashReport();
    } catch {
      return;
    }
    if (!pending) return;

    try {
      const deviceId = await this.resolveDeviceId();
      await apiReportStatus(
        { apiUrl: config.apiUrl, apiKey: config.apiKey },
        {
          appId: config.appId,
          deviceId,
          releaseId: pending.releaseId,
          event: "crash_detected",
          metadata: { label: pending.label, occurredAt: pending.occurredAt },
        },
      );
      await BeaconUpdaterNative.clearPendingCrashReport();
    } catch (err) {
      // Leave it queued for the next retry (next configure(), or a manual call) — never throw
      // out of a fire-and-forget path.
      this.log("flushPendingCrashReport: report-status failed, will retry later", { error: String(err) });
    }
  }
}

function generateRequestId(): string {
  return `req_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

export const BeaconUpdater = new BeaconUpdaterClient();
export default BeaconUpdater;
