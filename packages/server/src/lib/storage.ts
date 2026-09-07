import { createStorageProviderFromEnv } from "@beacon/providers";

// One provider instance per process, configured from BEACON_STORAGE_DRIVER + friends (see
// @beacon/providers/src/index.ts). Swapping backends never touches route code.
export const storage = createStorageProviderFromEnv();
