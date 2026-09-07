/**
 * Storage provider plugin interface (mirrors Hot Updater's plugin-based deploy targets).
 * `packages/server` is written entirely against this interface, so adding a new backend
 * (Cloudflare R2, Supabase Storage, Firebase, GCS, ...) never touches server route code —
 * only `createStorageProvider()` in ./index.ts needs a new branch.
 */
export interface StorageProvider {
  readonly name: string;
  /** Uploads a buffer at `key` and returns a URL the RN SDK can download it from directly. */
  upload(key: string, data: Buffer, contentType?: string): Promise<{ url: string }>;
  /** Fetches a previously-uploaded object (used server-side to diff a new bundle against the last release's). */
  download(key: string): Promise<Buffer>;
  delete(key: string): Promise<void>;
}
