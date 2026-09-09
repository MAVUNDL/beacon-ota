export { BeaconUpdater, default } from "./BeaconUpdater";

export { BeaconUpdaterProvider, useBeaconUpdate } from "./BeaconUpdaterProvider";
export type { BeaconUpdateState, BeaconUpdateStatus, BeaconUpdaterProviderProps } from "./BeaconUpdaterProvider";

export { BeaconQaSwitcherModal } from "./QaVersionSwitcher";
export type { BeaconQaSwitcherModalProps } from "./QaVersionSwitcher";

export type {
  ApplyUpdateOptions,
  BeaconUpdaterConfig,
  CurrentVersionInfo,
  DownloadedUpdate,
  DownloadProgress,
  GetDeviceId,
  PendingCrashReport,
  ProgressCallback,
  UpdateInfo,
  // Re-exported verbatim from @beacon/shared — see types.ts.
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
} from "./types";
export { DeploymentEventTypeEnum, InstallModeEnum, PlatformEnum, QaSessionStatusEnum } from "./types";

export { BOOT_FAILURE_THRESHOLD, AUTO_ROLLBACK_BOOT_ACK_DELAY_MS, NativeEvents, NATIVE_MODULE_NAME } from "./constants";

export { verifyBundleSignature, parseEd25519PublicKeyFromPem } from "./ed25519";
export { BeaconApiError } from "./api";

export type { Spec as NativeBeaconUpdaterSpec, BeaconUpdaterConstants } from "./NativeBeaconUpdater";
