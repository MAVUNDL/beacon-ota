import { LocalFsProvider } from "./localFs.js";
import { S3Provider } from "./s3.js";
import type { StorageProvider } from "./types.js";

export * from "./types.js";
export { LocalFsProvider } from "./localFs.js";
export { S3Provider } from "./s3.js";

/**
 * Reads `BEACON_STORAGE_DRIVER` (`local-fs` | `s3`) plus the relevant env vars and builds the
 * configured provider. Called once at server boot (packages/server/src/index.ts).
 */
export function createStorageProviderFromEnv(env: NodeJS.ProcessEnv = process.env): StorageProvider {
  const driver = env.BEACON_STORAGE_DRIVER ?? "local-fs";

  if (driver === "s3") {
    const required = ["BEACON_S3_BUCKET", "BEACON_S3_ACCESS_KEY_ID", "BEACON_S3_SECRET_ACCESS_KEY", "BEACON_S3_PUBLIC_BASE_URL"];
    for (const key of required) {
      if (!env[key]) throw new Error(`createStorageProviderFromEnv: missing ${key} for BEACON_STORAGE_DRIVER=s3`);
    }
    return new S3Provider({
      bucket: env.BEACON_S3_BUCKET!,
      region: env.BEACON_S3_REGION,
      endpoint: env.BEACON_S3_ENDPOINT,
      accessKeyId: env.BEACON_S3_ACCESS_KEY_ID!,
      secretAccessKey: env.BEACON_S3_SECRET_ACCESS_KEY!,
      publicBaseUrl: env.BEACON_S3_PUBLIC_BASE_URL!,
      forcePathStyle: env.BEACON_S3_FORCE_PATH_STYLE === "true",
    });
  }

  const rootDir = env.BEACON_LOCAL_STORAGE_DIR ?? "./.beacon-storage";
  const publicBaseUrl = env.BEACON_LOCAL_PUBLIC_BASE_URL ?? "http://localhost:4000/storage";
  return new LocalFsProvider(rootDir, publicBaseUrl);
}
