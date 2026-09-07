import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import type { StorageProvider } from "./types.js";

export interface S3ProviderConfig {
  bucket: string;
  region?: string;
  /** Set for R2 / MinIO / any S3-compatible endpoint; omit for real AWS S3. */
  endpoint?: string;
  accessKeyId: string;
  secretAccessKey: string;
  /** Public base URL bundles are served from (a CDN in front of the bucket, or the bucket's own public URL). */
  publicBaseUrl: string;
  forcePathStyle?: boolean;
}

/** Works against AWS S3, Cloudflare R2, Supabase Storage (S3-compatible mode), and MinIO. */
export class S3Provider implements StorageProvider {
  readonly name = "s3";
  private readonly client: S3Client;

  constructor(private readonly config: S3ProviderConfig) {
    this.client = new S3Client({
      region: config.region ?? "auto",
      endpoint: config.endpoint,
      forcePathStyle: config.forcePathStyle ?? Boolean(config.endpoint),
      credentials: {
        accessKeyId: config.accessKeyId,
        secretAccessKey: config.secretAccessKey,
      },
    });
  }

  async upload(key: string, data: Buffer, contentType = "application/octet-stream"): Promise<{ url: string }> {
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.config.bucket,
        Key: key,
        Body: data,
        ContentType: contentType,
      }),
    );
    return { url: `${this.config.publicBaseUrl.replace(/\/$/, "")}/${key}` };
  }

  async download(key: string): Promise<Buffer> {
    const res = await this.client.send(new GetObjectCommand({ Bucket: this.config.bucket, Key: key }));
    const bytes = await res.Body?.transformToByteArray();
    if (!bytes) throw new Error(`S3Provider: empty body for key ${key}`);
    return Buffer.from(bytes);
  }

  async delete(key: string): Promise<void> {
    await this.client.send(new DeleteObjectCommand({ Bucket: this.config.bucket, Key: key }));
  }
}
