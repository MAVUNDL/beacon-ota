/** Name the native module registers under on both platforms (`RCT_EXPORT_MODULE(BeaconUpdater)`
 *  on iOS, `ReactContextBaseJavaModule#getName() = "BeaconUpdater"` on Android). */
export const NATIVE_MODULE_NAME = "BeaconUpdater";

/** Event names emitted by the native module over its `NativeEventEmitter`. Kept as string
 *  constants (rather than inline literals) so JS and native-side comments can point at one
 *  definition. See `src/NativeBeaconUpdater.ts` for the payload shape of each. */
export const NativeEvents = {
  /** Fired repeatedly during `downloadFile()`. Payload: `{ requestId, bytesWritten, contentLength }`. */
  DOWNLOAD_PROGRESS: "BeaconUpdater/downloadProgress",
} as const;

/**
 * Consecutive failed cold boots (app launched, and neither `markBootSuccessful()` nor a new
 * `notifyAppReady()` ack arrived before the *next* launch) after which the native side auto-
 * reverts to the last-known-good bundle. `2` matches the convention used by CodePush/Expo
 * Updates: the first failed boot could plausibly be a fluke (e.g. OOM-killed by the OS while
 * backgrounded before it had a chance to render), so we only trip the rollback on the second.
 * See the "Crash-aware rollback contract" section of the README for the full native-side state
 * machine this constant governs.
 */
export const BOOT_FAILURE_THRESHOLD = 2;

/** Default ms of healthy render time required before `notifyAppReady()`'s ack is considered
 *  meaningful. Overridable via `BeaconUpdaterConfig.bootAckDelayMs`. */
export const AUTO_ROLLBACK_BOOT_ACK_DELAY_MS = 3000;
