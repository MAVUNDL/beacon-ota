import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { StorageProvider } from "./types.js";

/**
 * Development/self-test storage backend: writes bundles to a local directory and serves them
 * back over the server's own `/storage/*` static route. Not meant for production — swap to
 * S3Provider (or a Cloudflare R2 / MinIO endpoint, both S3-compatible) via BEACON_STORAGE_DRIVER.
 */
export class LocalFsProvider implements StorageProvider {
  readonly name = "local-fs";

  constructor(
    private readonly rootDir: string,
    private readonly publicBaseUrl: string,
  ) {}

  async upload(key: string, data: Buffer): Promise<{ url: string }> {
    const filePath = join(this.rootDir, key);
    await mkdir(dirname(filePath), { recursive: true });
    await writeFile(filePath, data);
    return { url: `${this.publicBaseUrl.replace(/\/$/, "")}/${key}` };
  }

  async download(key: string): Promise<Buffer> {
    return readFile(join(this.rootDir, key));
  }

  async delete(key: string): Promise<void> {
    await rm(join(this.rootDir, key), { force: true });
  }
}
