import {
  S3Client,
  type S3ClientConfig,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
  HeadObjectCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import fs from 'fs/promises';
import path from 'path';
import crypto from 'crypto';
import { Readable } from 'stream';
import { logger } from '@/utils/logger';

export type StorageBackendType =
  | 'cloudflare-r2'
  | 'backblaze-b2'
  | 'wasabi'
  | 'hetzner'
  | 'aws-s3'
  | 'minio'
  | 'local-disk';

interface StorageConfig {
  backend: StorageBackendType;
  bucket: string;
  region: string;
  endpoint?: string;
  accessKeyId?: string;
  secretAccessKey?: string;
  publicUrl?: string;
  forcePathStyle?: boolean;
  localUploadDir: string;
  localCacheEnabled: boolean;
}

interface PutObjectOptions {
  key: string;
  buffer: Buffer;
  contentType: string;
  metadata?: Record<string, string>;
  isPublic?: boolean;
  /** New media objects must not overwrite an existing authoritative key. */
  createOnly?: boolean;
}

interface StoredObjectMetadata {
  key: string;
  sizeBytes: number;
  contentType: string;
  sha256: string;
  etag?: string;
  url: string;
  publicUrl?: string | null;
  storageBackend: StorageBackendType;
  lastModified?: Date;
}

interface PresignedUrlOptions {
  key: string;
  contentType?: string;
  expiresInSeconds?: number;
  filename?: string;
  /** For an upload: the exact size in bytes, signed into the URL so storage refuses any other. */
  contentLength?: number;
}

const BACKEND_RULES: Array<{
  type: StorageBackendType;
  matches: (norm: string, endpoint?: string) => boolean;
}> = [
  {
    type: 'local-disk',
    matches: (norm) => ['local', 'local-disk', 'disk'].includes(norm),
  },
  {
    type: 'backblaze-b2',
    matches: (norm, ep) => ['b2', 'backblaze', 'backblaze-b2'].includes(norm) || Boolean(ep?.includes('backblazeb2.com')),
  },
  {
    type: 'cloudflare-r2',
    matches: (norm, ep) => ['r2', 'cloudflare', 'cloudflare-r2'].includes(norm) || Boolean(ep?.includes('r2.cloudflarestorage.com')),
  },
  {
    type: 'wasabi',
    matches: (norm, ep) => norm === 'wasabi' || Boolean(ep?.includes('wasabisys.com')),
  },
  {
    type: 'hetzner',
    matches: (norm, ep) => norm === 'hetzner' || Boolean(ep?.includes('hetzner.com') || ep?.includes('your-objectstorage.com')),
  },
  {
    type: 'minio',
    matches: (norm, ep) => norm === 'minio' || Boolean(ep?.includes('localhost') || ep?.includes('127.0.0.1')),
  },
  {
    type: 'aws-s3',
    matches: (norm) => ['s3', 'aws-s3', 'aws'].includes(norm),
  },
];

export function resolveBackendType(
  bucket: string,
  accessKeyId?: string,
  endpoint?: string,
  rawBackend?: string
): StorageBackendType {
  const norm = (rawBackend || '').toLowerCase().trim();

  for (const rule of BACKEND_RULES) {
    if (rule.matches(norm, endpoint)) {
      return rule.type;
    }
  }

  if (!bucket || (!accessKeyId && !endpoint)) {
    return 'local-disk';
  }

  return 'aws-s3';
}

/** The object is definitely not in storage (not a network or permission failure). */
export class ObjectNotFoundError extends Error {
  constructor(key: string, options?: { cause?: unknown }) {
    super(`Object not found: ${key}`, options);
    this.name = 'ObjectNotFoundError';
  }
}

const S3_NOT_FOUND = new Set(['NoSuchKey', 'NotFound']);

/** The local file does not exist (as opposed to existing but being unreadable). */
function isAbsentOnDisk(err: unknown): boolean {
  const code = typeof err === 'object' && err !== null && 'code' in err ? String(err.code) : '';
  return code === 'ENOENT' || code === 'ENOTDIR';
}

/** A definite not-found from S3/R2 becomes ObjectNotFoundError; anything else stays a plain error. */
function s3ReadError(key: string, err: unknown): Error {
  const name = typeof err === 'object' && err !== null && 'name' in err ? String(err.name) : '';
  return S3_NOT_FOUND.has(name) ? new ObjectNotFoundError(key, { cause: err }) : new Error(`Object not found: ${key}`, { cause: err });
}

class ObjectStorageService {
  private static instance: ObjectStorageService | null = null;
  private s3Client: S3Client | null = null;
  private conditionalWriteClient: S3Client | null = null;
  private config: StorageConfig;

  private constructor() {
    this.config = this.loadConfig();
    this.initClient();
  }

  public static getInstance(): ObjectStorageService {
    if (!ObjectStorageService.instance) {
      ObjectStorageService.instance = new ObjectStorageService();
    }
    return ObjectStorageService.instance;
  }

  private loadConfig(): StorageConfig {
    const rawBackend = (process.env.STORAGE_BACKEND || '').toLowerCase();
    const endpoint = process.env.S3_ENDPOINT || process.env.R2_ENDPOINT || undefined;
    const bucket = process.env.S3_BUCKET || process.env.R2_BUCKET || '';
    const region = process.env.S3_REGION || process.env.R2_REGION || 'auto';
    const accessKeyId = process.env.S3_ACCESS_KEY_ID || process.env.R2_ACCESS_KEY_ID || undefined;
    const secretAccessKey = process.env.S3_SECRET_ACCESS_KEY || process.env.R2_SECRET_ACCESS_KEY || undefined;
    const publicUrl = process.env.S3_PUBLIC_URL || process.env.R2_PUBLIC_URL || process.env.CDN_URL || undefined;
    const forcePathStyle = process.env.S3_FORCE_PATH_STYLE === 'true';
    const localUploadDir = path.resolve(process.env.UPLOAD_DIR || path.join(__dirname, '../../uploads'));
    const localCacheEnabled = process.env.LOCAL_CACHE_ENABLED !== 'false';
    const backend = resolveBackendType(bucket, accessKeyId, endpoint, rawBackend);

    return {
      backend,
      bucket,
      region,
      endpoint,
      accessKeyId,
      secretAccessKey,
      publicUrl,
      forcePathStyle,
      localUploadDir,
      localCacheEnabled,
    };
  }

  private initClient(): void {
    if (this.config.backend === 'local-disk' || !this.config.bucket) {
      this.s3Client = null;
      return;
    }

    try {
      const clientOptions: S3ClientConfig = {
        region: this.config.region,
        endpoint: this.config.endpoint,
        credentials: (this.config.accessKeyId && this.config.secretAccessKey) ? {
          accessKeyId: this.config.accessKeyId,
          secretAccessKey: this.config.secretAccessKey,
        } : undefined,
        forcePathStyle: this.config.forcePathStyle || this.config.backend === 'minio',
        // Give up on a store that does not connect, or stops sending, rather than holding
        // an upload or a photo request open. Idle time, not total time: a large archive
        // that keeps moving is never cut off.
        requestHandler: { connectionTimeout: 5_000, socketTimeout: 60_000 },
      };
      this.s3Client = new S3Client(clientOptions);
      // A completed single-attempt conditional write has no hidden SDK retry
      // still in flight. Failed or ambiguous writes remain durable intents.
      this.conditionalWriteClient = new S3Client({ ...clientOptions, maxAttempts: 1 });
      logger.info(`[ObjectStorage] Initialized ${this.config.backend} client (Bucket: ${this.config.bucket})`);
    } catch (error) {
      logger.error('[ObjectStorage] Failed to initialize S3 client, falling back to local disk:', error);
      this.s3Client = null;
      this.conditionalWriteClient = null;
      this.config.backend = 'local-disk';
    }
  }

  public isCloudConfigured(): boolean {
    return this.s3Client !== null && Boolean(this.config.bucket);
  }

  public getBackendType(): StorageBackendType {
    return this.config.backend;
  }

  public getConfig(): Readonly<StorageConfig> {
    return { ...this.config };
  }

  private sanitizeKey(key: string): string {
    const normalized = key.replace(/\\/g, '/').replace(/^\/+/, '');
    if (normalized.includes('..') || normalized.includes('\0')) {
      throw new Error('Invalid storage key: directory traversal prohibited');
    }
    return normalized;
  }

  private getLocalPath(key: string): string {
    const cleanKey = this.sanitizeKey(key);
    const resolvedBase = path.resolve(this.config.localUploadDir);
    const resolvedPath = path.resolve(resolvedBase, cleanKey);
    if (!resolvedPath.startsWith(resolvedBase + path.sep) && resolvedPath !== resolvedBase) {
      throw new Error(`Invalid storage key: path traversal detected (${key})`);
    }
    return resolvedPath;
  }

  private async ensureParentDir(filePath: string): Promise<void> {
    await fs.mkdir(path.dirname(filePath), { recursive: true });
  }

  private async putCloudObject(client: S3Client, key: string, options: PutObjectOptions): Promise<string | undefined> {
    try {
      const command = new PutObjectCommand({
        Bucket: this.config.bucket,
        Key: key,
        Body: options.buffer,
        ContentType: options.contentType,
        Metadata: options.metadata,
        ...(options.createOnly ? { IfNoneMatch: '*' } : {}),
      });
      // Conditional refusal must never downgrade to an unconditional write.
      const res = options.createOnly
        ? await client.send(command, { abortSignal: AbortSignal.timeout(60_000) })
        : await client.send(command);
      return res.ETag?.replace(/"/g, '');
    } catch (err) {
      logger.error(`[ObjectStorage] Cloud upload failed for key ${key}:`, err);
      throw new Error(`Object storage upload failed: ${(err as Error).message}`, { cause: err });
    }
  }

  private async putLocalObject(key: string, options: PutObjectOptions): Promise<void> {
    // New private media in cloud storage must not create replica-local copies.
    if (this.s3Client && (!this.config.localCacheEnabled || options.createOnly)) return;
    try {
      const localPath = this.getLocalPath(key);
      await this.ensureParentDir(localPath);
      // Local-only storage is authoritative. Cloud storage keeps a derived cache.
      await fs.writeFile(localPath, options.buffer, {
        mode: 0o600,
        flag: options.createOnly && !this.s3Client ? 'wx' : 'w',
      });
    } catch (err) {
      if (!this.s3Client) {
        logger.error(`[ObjectStorage] Local write failed for ${key}:`, err);
        throw new Error(`Local storage write failed: ${(err as Error).message}`, { cause: err });
      }
      logger.warn(`[ObjectStorage] Local cache write failed for ${key} (non-fatal):`, err);
    }
  }

  public async putObject(options: PutObjectOptions): Promise<StoredObjectMetadata> {
    const key = this.sanitizeKey(options.key);
    const sha256 = crypto.createHash('sha256').update(options.buffer).digest('hex');
    const cloud = this.s3Client && this.config.bucket;
    const client = options.createOnly ? this.conditionalWriteClient : this.s3Client;
    if (cloud && !client) throw new Error('Required object storage writer unavailable');
    const etag = cloud && client ? await this.putCloudObject(client, key, options) : undefined;
    await this.putLocalObject(key, options);
    const publicUrl = this.config.publicUrl ? `${this.config.publicUrl.replace(/\/+$/, '')}/${key}` : null;
    const internalUrl = `/api/v1/upload/file/${key}`;

    return {
      key,
      sizeBytes: options.buffer.length,
      contentType: options.contentType,
      sha256,
      etag,
      url: publicUrl || internalUrl,
      publicUrl,
      storageBackend: this.config.backend,
      lastModified: new Date(),
    };
  }

  public async getObject(key: string): Promise<Buffer> {
    const cleanKey = this.sanitizeKey(key);

    // Check local disk cache first
    const localPath = this.getLocalPath(cleanKey);
    let localError: unknown;
    try {
      return await fs.readFile(localPath);
    } catch (err) {
      // Not on local disk (or unreadable): try Cloudflare R2 / S3 next, when configured.
      localError = err;
    }

    if (this.s3Client && this.config.bucket) {
      try {
        const command = new GetObjectCommand({
          Bucket: this.config.bucket,
          Key: cleanKey,
        });
        const response = await this.s3Client.send(command);
        if (!response.Body) {
          throw new Error('Empty response body from object storage');
        }

        const byteArray = await response.Body.transformToByteArray();
        const buffer = Buffer.from(byteArray);

        // A cloud read may have begun before a concurrent deletion. Do not
        // repopulate disk from its response: an asynchronous cache fill can
        // resurrect bytes after strict deletion has already acknowledged them.
        return buffer;
      } catch (err) {
        logger.error(`[ObjectStorage] Failed to get object ${cleanKey} from S3/R2:`, err);
        throw s3ReadError(cleanKey, err);
      }
    }

    // No bucket configured: only a definite absence means the file is gone. Anything else
    // (permissions, a full or failing disk) is a real error, not a missing file.
    if (isAbsentOnDisk(localError)) throw new ObjectNotFoundError(cleanKey, { cause: localError });
    throw localError instanceof Error ? localError : new Error(`Could not read ${cleanKey}`, { cause: localError });
  }

  public async getObjectStream(key: string): Promise<{ stream: Readable; contentType?: string; contentLength?: number }> {
    const cleanKey = this.sanitizeKey(key);

    if (this.s3Client && this.config.bucket) {
      try {
        const command = new GetObjectCommand({
          Bucket: this.config.bucket,
          Key: cleanKey,
        });
        const response = await this.s3Client.send(command);
        if (response.Body) {
          return {
            stream: response.Body as unknown as Readable,
            contentType: response.ContentType,
            contentLength: response.ContentLength,
          };
        }
      } catch (err) {
        logger.warn(`[ObjectStorage] Stream from S3/R2 failed for ${cleanKey}, falling back to local:`, err);
      }
    }

    const localPath = this.getLocalPath(cleanKey);
    const stats = await fs.stat(localPath);
    const { createReadStream } = await import('fs');
    return {
      stream: createReadStream(localPath),
      contentLength: stats.size,
    };
  }

  public async deleteObject(key: string, options: { strict?: boolean } = {}): Promise<void> {
    const cleanKey = this.sanitizeKey(key);
    const failures: unknown[] = [];

    if (this.s3Client && this.config.bucket) {
      try {
        await this.s3Client.send(new DeleteObjectCommand({
          Bucket: this.config.bucket,
          Key: cleanKey,
        }), { abortSignal: AbortSignal.timeout(30_000) });
      } catch (err) {
        logger.warn(`[ObjectStorage] Failed to delete from S3/R2 (${cleanKey}):`, err);
        failures.push(err);
      }
    }

    const localPath = this.getLocalPath(cleanKey);
    try {
      await fs.rm(localPath, { force: true });
    } catch (err) {
      logger.warn(`[ObjectStorage] Failed to remove local file (${cleanKey}):`, err);
      failures.push(err);
    }
    if (options.strict && failures.length) {
      throw new AggregateError(failures, 'Object storage deletion could not be confirmed');
    }
  }

  public async hasObject(key: string): Promise<boolean> {
    const cleanKey = this.sanitizeKey(key);
    const localPath = this.getLocalPath(cleanKey);
    try {
      await fs.access(localPath);
      return true;
    } catch {
      // Check cloud
    }

    if (this.s3Client && this.config.bucket) {
      try {
        await this.s3Client.send(new HeadObjectCommand({
          Bucket: this.config.bucket,
          Key: cleanKey,
        }));
        return true;
      } catch {
        return false;
      }
    }

    return false;
  }

  /**
   * Read client-writable staging bytes directly from cloud, never the local cache.
   * Check the actual GET response length and bound the stream independently of HEAD.
   */
  public async readDirectStagingObject(key: string, expectedBytes: number): Promise<Buffer> {
    const cleanKey = this.sanitizeKey(key);
    if (!cleanKey.startsWith('direct-staging-') || !Number.isSafeInteger(expectedBytes) || expectedBytes <= 0) {
      throw new Error('Invalid direct upload staging request');
    }
    if (!this.s3Client || !this.config.bucket) throw new Error('Direct upload requires cloud object storage');
    const controller = new AbortController();
    const timeoutMs = 60_000;
    let body: Readable | undefined;
    // The deadline covers both the request and a stalled response body.
    const timer = setTimeout(() => {
      controller.abort();
      body?.destroy(new Error('Direct upload staging read timed out'));
    }, timeoutMs);
    try {
      const response = await this.s3Client.send(
        new GetObjectCommand({ Bucket: this.config.bucket, Key: cleanKey }),
        { abortSignal: controller.signal }
      );
      if (!(response.Body instanceof Readable)) throw new Error('Invalid staging object stream');
      body = response.Body;
      if (controller.signal.aborted) throw new Error('Direct upload staging read timed out');
      if (response.ContentLength !== expectedBytes) throw new Error('File size does not match the declared size');
      // Allocate once rather than retain both all chunks and a second concatenated copy.
      const buffer = Buffer.alloc(expectedBytes);
      let total = 0;
      for await (const chunk of body) {
        const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        if (total + bytes.length > expectedBytes) throw new Error('File size does not match the declared size');
        bytes.copy(buffer, total);
        total += bytes.length;
      }
      if (total !== expectedBytes) throw new Error('File size does not match the declared size');
      return buffer;
    } finally {
      clearTimeout(timer);
      body?.destroy();
    }
  }

  public async getPresignedUploadUrl(options: PresignedUrlOptions): Promise<string> {
    const cleanKey = this.sanitizeKey(options.key);
    if (!this.s3Client || !this.config.bucket) {
      throw new Error('Presigned upload URLs require cloud object storage (Cloudflare R2, S3, or B2)');
    }

    const command = new PutObjectCommand({
      Bucket: this.config.bucket,
      Key: cleanKey,
      ContentType: options.contentType || 'application/octet-stream',
      ...(options.contentLength ? { ContentLength: options.contentLength } : {}),
    });

    return getSignedUrl(this.s3Client, command, {
      expiresIn: options.expiresInSeconds || 3600,
    });
  }

  public async getPresignedDownloadUrl(options: PresignedUrlOptions): Promise<string> {
    const cleanKey = this.sanitizeKey(options.key);
    if (!this.s3Client || !this.config.bucket) {
      return `/api/v1/upload/file/${cleanKey}`;
    }

    const command = new GetObjectCommand({
      Bucket: this.config.bucket,
      Key: cleanKey,
      ResponseContentDisposition: options.filename
        ? `attachment; filename="${encodeURIComponent(options.filename)}"`
        : undefined,
    });

    return getSignedUrl(this.s3Client, command, {
      expiresIn: options.expiresInSeconds || 3600,
    });
  }
}

export const objectStorage = ObjectStorageService.getInstance();
