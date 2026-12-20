import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

import { NotFoundError, ValidationError } from "@/domain/errors/domain-error";
import type {
  FileStorage,
  GetUrlOptions,
  StoredObject,
  StoredObjectBody,
  UploadFileInput,
} from "@/domain/ports/file-storage";
import { isSensitiveFilePurpose } from "@/infrastructure/storage/file-access";
import {
  assertSafeStorageKey,
  buildObjectKey,
  sanitizeFileName,
} from "@/infrastructure/storage/object-key";

const CONDITIONAL_CONFLICT_ATTEMPTS = 3;

function httpStatusOf(error: unknown): number | undefined {
  const e = error as { name?: string; $metadata?: { httpStatusCode?: number } } | null;
  if (e?.$metadata?.httpStatusCode) return e.$metadata.httpStatusCode;
  if (e?.name === "PreconditionFailed") return 412;
  if (e?.name === "ConditionalRequestConflict") return 409;
  return undefined;
}

export type S3FileStorageOptions = {
  bucket: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  endpoint?: string;
  forcePathStyle?: boolean;
  /** Optional public/CDN base; otherwise signed GET URLs are used. */
  publicBaseUrl?: string;
};

export class S3FileStorage implements FileStorage {
  private readonly client: S3Client;
  private readonly bucket: string;
  private readonly publicBaseUrl?: string;

  constructor(options: S3FileStorageOptions) {
    if (!options.bucket) {
      throw new ValidationError("S3_BUCKET is required for S3 storage");
    }
    this.bucket = options.bucket;
    this.publicBaseUrl = options.publicBaseUrl?.replace(/\/$/, "");
    this.client = new S3Client({
      region: options.region,
      endpoint: options.endpoint,
      forcePathStyle: options.forcePathStyle ?? Boolean(options.endpoint),
      credentials: {
        accessKeyId: options.accessKeyId,
        secretAccessKey: options.secretAccessKey,
      },
    });
  }

  async upload(input: UploadFileInput): Promise<StoredObject> {
    const key = buildObjectKey(input.purpose, input.ownerId, input.fileName, input.objectId);
    const command = new PutObjectCommand({
      Bucket: this.bucket,
      Key: key,
      Body: input.body,
      ContentType: input.contentType,
      // Encrypt at rest explicitly rather than relying on the bucket's
      // default encryption setting, which can drift or be misconfigured.
      ServerSideEncryption: "AES256",
      Metadata: {
        originalfilename: sanitizeFileName(input.fileName),
      },
      // Deterministic key -> create-only (see UploadFileInput.objectId).
      // PutObject `If-None-Match: *` (S3 conditional writes; also R2) is
      // evaluated atomically by the service: an existing object answers
      // 412 PreconditionFailed and is left untouched. Random keys: a plain
      // PutObject, exactly as before.
      ...(input.objectId ? { IfNoneMatch: "*" } : {}),
    });
    if (input.objectId) {
      await this.putCreateOnly(command);
    } else {
      await this.client.send(command);
    }

    return {
      key,
      contentType: input.contentType,
      sizeBytes: input.body.byteLength,
      originalFileName: sanitizeFileName(input.fileName),
    };
  }

  /**
   * 412 -> the object already exists: success, nothing rewritten.
   * 409 ConditionalRequestConflict (a concurrent write to the same key was
   * in flight) -> the SDK contract says to retry; bounded, after which the
   * error propagates and the client's own idempotent retry takes over.
   */
  private async putCreateOnly(command: PutObjectCommand): Promise<void> {
    for (let attempt = 1; ; attempt += 1) {
      try {
        await this.client.send(command);
        return;
      } catch (error) {
        const status = httpStatusOf(error);
        if (status === 412) return;
        if (status === 409 && attempt < CONDITIONAL_CONFLICT_ATTEMPTS) continue;
        throw error;
      }
    }
  }

  async delete(key: string): Promise<void> {
    assertSafeStorageKey(key);
    await this.client.send(
      new DeleteObjectCommand({
        Bucket: this.bucket,
        Key: key,
      }),
    );
  }

  async getObject(key: string): Promise<StoredObjectBody> {
    assertSafeStorageKey(key);
    try {
      const result = await this.client.send(
        new GetObjectCommand({
          Bucket: this.bucket,
          Key: key,
        }),
      );
      if (!result.Body) {
        throw new NotFoundError("StoredFile", key);
      }
      const bytes = await result.Body.transformToByteArray();
      return {
        body: bytes,
        contentType: result.ContentType ?? "application/octet-stream",
        originalFileName: result.Metadata?.originalfilename,
      };
    } catch (error) {
      const name = (error as { name?: string }).name;
      if (name === "NoSuchKey" || name === "NotFound") {
        throw new NotFoundError("StoredFile", key);
      }
      throw error;
    }
  }

  async getUrl(key: string, options?: GetUrlOptions): Promise<string> {
    assertSafeStorageKey(key);
    const purpose = key.split("/")[0] ?? "";

    // Sensitive objects never use a permanent public/CDN base URL.
    // Callers should prefer /api/files for session-authorized access.
    if (isSensitiveFilePurpose(purpose)) {
      const expiresIn = Math.min(options?.expiresInSeconds ?? 60, 120);
      return getSignedUrl(
        this.client,
        new GetObjectCommand({
          Bucket: this.bucket,
          Key: key,
          ResponseContentDisposition: "attachment",
        }),
        { expiresIn },
      );
    }

    if (this.publicBaseUrl) {
      return `${this.publicBaseUrl}/${key.split("/").map(encodeURIComponent).join("/")}`;
    }
    const expiresIn = options?.expiresInSeconds ?? 60 * 15;
    return getSignedUrl(
      this.client,
      new GetObjectCommand({
        Bucket: this.bucket,
        Key: key,
      }),
      { expiresIn },
    );
  }
}
