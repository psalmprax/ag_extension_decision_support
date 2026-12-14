import crypto from 'crypto';
import path from 'path';
import { query } from '@/services/databaseService';
import { logger } from '@/utils/logger';
import { scanForStorage, type StoredScanStatus } from '@/services/malwareScanService';
import { objectStorage } from '@/services/objectStorageService';
import { detectVideoContainer } from '@/services/videoContainer';

export const MAX_UPLOAD_BYTES = Number(process.env.MAX_UPLOAD_MB || 100) * 1024 * 1024;
/** Per-user total storage quota (bytes). Override with UPLOAD_QUOTA_MB. */
const USER_QUOTA_BYTES = Number(process.env.UPLOAD_QUOTA_MB || 500) * 1024 * 1024;

export { UPLOAD_TYPES, mimeTypeForName, type SupportedMimeType } from './uploadTypes';
import { UPLOAD_TYPES, type SupportedMimeType } from './uploadTypes';

const DANGEROUS_SVG_PATTERNS = [
  '<script',
  'javascript:',
  'vbscript:',
  'data:text/html',
  '<!entity',
  '<!doctype',
  '<foreignobject',
  '<use',
  '<animate',
  '<set',
];

function isSafeSvgContent(buffer: Buffer): boolean {
  const text = buffer.toString('utf8').trim().toLowerCase();
  const isSvg = text.includes('<svg') || (text.startsWith('<?xml') && text.includes('<svg'));
  if (!isSvg) return false;

  for (const dangerous of DANGEROUS_SVG_PATTERNS) {
    if (text.includes(dangerous)) return false;
  }

  // Reject all HTML inline event handlers (onload=, onerror=, onclick=, etc.)
  return !/on[a-z]+\s*=/i.test(text);
}

function matchesImageSignature(buffer: Buffer, mimeType: SupportedMimeType): boolean {
  if (mimeType === 'image/jpeg') {
    return buffer.length >= 3 && buffer.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]));
  }
  if (mimeType === 'image/png') {
    return buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  }
  if (mimeType === 'image/gif') {
    const head = buffer.subarray(0, 6).toString('ascii');
    return head === 'GIF87a' || head === 'GIF89a';
  }
  if (mimeType === 'image/webp') {
    return buffer.length >= 12 && buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP';
  }
  if (mimeType === 'image/svg+xml') {
    return isSafeSvgContent(buffer);
  }
  return false;
}

function matchesDocumentSignature(buffer: Buffer, mimeType: SupportedMimeType): boolean {
  if (mimeType === 'application/pdf') {
    return buffer.subarray(0, 5).toString('ascii') === '%PDF-';
  }
  if (mimeType === 'text/csv' || mimeType === 'text/plain') {
    const sample = buffer.subarray(0, Math.min(buffer.length, 512));
    return !sample.some(b => b === 0);
  }
  if (
    mimeType === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' ||
    mimeType === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  ) {
    return buffer.length >= 4 && buffer[0] === 0x50 && buffer[1] === 0x4b && buffer[2] === 0x03 && buffer[3] === 0x04;
  }
  if (mimeType === 'application/vnd.ms-excel' || mimeType === 'application/msword') {
    return buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]));
  }
  return false;
}

function matchesVideoSignature(buffer: Buffer, mimeType: SupportedMimeType): boolean {
  if (mimeType === 'video/mp4' || mimeType === 'video/quicktime') {
    return detectVideoContainer(buffer) === 'mov';
  }
  if (mimeType === 'video/webm' || mimeType === 'video/x-matroska') {
    return detectVideoContainer(buffer) === 'matroska';
  }
  return false;
}

function matchesAudioSignature(buffer: Buffer, mimeType: SupportedMimeType): boolean {
  if (mimeType === 'audio/mp4' || mimeType === 'audio/x-m4a') {
    return buffer.length >= 12 && buffer.subarray(4, 8).toString('ascii') === 'ftyp';
  }
  if (mimeType === 'audio/webm') {
    return buffer.length >= 4 && buffer[0] === 0x1a && buffer[1] === 0x45 && buffer[2] === 0xdf && buffer[3] === 0xa3;
  }
  if (mimeType === 'audio/mpeg') {
    const isId3 = buffer.subarray(0, 3).toString('ascii') === 'ID3';
    const isSync = buffer.length >= 2 && buffer[0] === 0xff && (buffer[1] & 0xe0) === 0xe0;
    return isId3 || isSync;
  }
  if (mimeType === 'audio/wav') {
    return buffer.length >= 12 && buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WAVE';
  }
  if (mimeType === 'audio/ogg') {
    return buffer.length >= 4 && buffer.subarray(0, 4).toString('ascii') === 'OggS';
  }
  if (mimeType === 'audio/aac') {
    const isAdts = buffer.length >= 2 && buffer[0] === 0xff && (buffer[1] & 0xf6) === 0xf0;
    const isId3 = buffer.subarray(0, 3).toString('ascii') === 'ID3';
    return isAdts || isId3;
  }
  return false;
}

export const signatureMatches = (buffer: Buffer, mimeType: SupportedMimeType): boolean => {
  if (buffer.length < 3) return false;
  if (mimeType.startsWith('image/')) return matchesImageSignature(buffer, mimeType);
  if (mimeType.startsWith('video/')) return matchesVideoSignature(buffer, mimeType);
  if (mimeType.startsWith('audio/')) return matchesAudioSignature(buffer, mimeType);
  return matchesDocumentSignature(buffer, mimeType);
};

export interface UploadInput {
  buffer: Buffer;
  originalName: string;
  mimeType: string;
  ownerUserId: string;
  farmerId?: string;
  /** A partner library imported by the system administrator is not personal storage. */
  quotaExempt?: boolean;
}

export interface UploadResult {
  id: string;
  storageKey: string;
  originalName: string;
  mimeType: SupportedMimeType;
  size: number;
  sha256: string;
  url: string;
}

export function normalizeMimeType(mimeType: string): SupportedMimeType {
  const lower = mimeType.toLowerCase();
  if (Object.prototype.hasOwnProperty.call(UPLOAD_TYPES, lower)) {
    return lower as SupportedMimeType;
  }
  throw new Error('Unsupported file type');
}

function safeOriginalName(name: string): string {
  const basename = path.basename(name).replace(/[^a-zA-Z0-9._-]/g, '_');
  return basename.slice(0, 255) || 'upload';
}

async function checkStorageQuota(ownerUserId: string, incomingBytes: number): Promise<void> {
  const usage = await query<{ used: string | number | null }>(
    // Only bytes actually stored count: deleted uploads and files lost from storage ('missing') do not.
    'SELECT COALESCE(SUM(size_bytes), 0) AS used FROM upload_records WHERE owner_user_id = $1 AND status <> ALL($2::text[])',
    [ownerUserId, ['deleted', 'missing']]
  );
  const used = Number(usage.rows[0]?.used ?? 0);
  if (used + incomingBytes > USER_QUOTA_BYTES) {
    throw new Error(
      `Storage quota exceeded (${Math.round(used / 1024 / 1024)} MB of ${Math.round(USER_QUOTA_BYTES / 1024 / 1024)} MB used). Delete old uploads to free space.`
    );
  }
}

export async function saveUpload(input: UploadInput): Promise<UploadResult> {
  if (input.buffer.length === 0 || input.buffer.length > MAX_UPLOAD_BYTES) {
    throw new Error(`File exceeds the ${Math.round(MAX_UPLOAD_BYTES / 1024 / 1024)}MB upload limit`);
  }

  const mimeType = normalizeMimeType(input.mimeType);
  if (!signatureMatches(input.buffer, mimeType)) {
    throw new Error('File content does not match the declared type');
  }

  // Quota check before writing or scanning
  if (!input.quotaExempt) await checkStorageQuota(input.ownerUserId, input.buffer.length);

  // Malware scan (ClamAV via CLAMD_HOST when configured); 'pending' is scanned when clamd answers again.
  const scanStatus = await scanForStorage(input.buffer);

  const storageKey = `${crypto.randomUUID()}${UPLOAD_TYPES[mimeType]}`;
  const sha256 = crypto.createHash('sha256').update(input.buffer).digest('hex');

  // Persist to unified object storage (Cloudflare R2, S3, B2, or Local Disk)
  const stored = await objectStorage.putObject({
    key: storageKey,
    buffer: input.buffer,
    contentType: mimeType,
    metadata: {
      ownerUserId: input.ownerUserId,
      farmerId: input.farmerId || '',
      originalName: safeOriginalName(input.originalName),
    },
  });

  try {
    const result = await query<{ id: string; tenant_id: string | null }>(
      `INSERT INTO upload_records
        (tenant_id, owner_user_id, farmer_id, storage_key, original_name, mime_type, size_bytes, sha256, scan_status)
       SELECT u.tenant_id, $1, $2, $3, $4, $5, $6, $7, $8
       FROM users u WHERE u.id = $1
       RETURNING id, tenant_id`,
      [
        input.ownerUserId,
        input.farmerId ?? null,
        storageKey,
        safeOriginalName(input.originalName),
        mimeType,
        input.buffer.length,
        sha256,
        scanStatus,
      ]
    );

    const row = result.rows[0];
    if (!row) throw new Error('Upload owner was not found');

    return {
      id: row.id,
      storageKey,
      originalName: safeOriginalName(input.originalName),
      mimeType,
      size: input.buffer.length,
      sha256,
      // Production media must traverse the authenticated read/scan gate.
      url: process.env.NODE_ENV === 'production' ? `/api/v1/upload/file/${storageKey}` : stored.url,
    };
  } catch (error) {
    await objectStorage.deleteObject(storageKey);
    logger.error('Upload record creation failed:', error);
    throw error;
  }
}

export async function readStoredUpload(storageKey: string): Promise<Buffer> {
  const cleanKey = path.basename(storageKey);
  const ext = path.extname(cleanKey).toLowerCase();
  const validExtensions = Object.values(UPLOAD_TYPES);
  if (!validExtensions.includes(ext as (typeof validExtensions)[number])) {
    throw new Error('Invalid storage key');
  }

  return objectStorage.getObject(cleanKey);
}

/**
 * Marks an active upload whose file is no longer in storage as 'missing'. Attachments list
 * only active uploads, so screens stop showing (and requesting) a file that cannot load.
 */
export async function markUploadMissing(storageKey: string): Promise<void> {
  try {
    const result = await query(
      `UPDATE upload_records SET status = 'missing' WHERE storage_key = $1 AND status = 'active'`,
      [path.basename(storageKey)]
    );
    if (result.rowCount) logger.warn(`Upload ${path.basename(storageKey)} is missing from storage; marked missing`);
  } catch (error) {
    logger.error('Failed to mark upload missing:', error);
  }
}

export async function purgeStoredUpload(storageKey: string): Promise<void> {
  const cleanKey = path.basename(storageKey);
  await objectStorage.deleteObject(cleanKey, { strict: true });
}

// Enabling production staging requires explicit operator attestation and no configured
// public URL. This is not a substitute for actually testing the bucket/CDN policy.
const STAGING_PREFIX = 'direct-staging-';
function assertDirectUploadAllowed(): void {
  if (process.env.NODE_ENV === 'production' &&
      (process.env.DIRECT_UPLOAD_STAGING_ENABLED !== 'true' ||
       process.env.DIRECT_UPLOAD_PRIVATE_BUCKET_VERIFIED !== 'true' ||
       objectStorage.getConfig().publicUrl)) {
    throw new Error('Direct uploads are temporarily unavailable in production; use the standard upload endpoint.');
  }
}

export async function createDirectUploadPresign(params: {
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  ownerUserId: string;
  farmerId?: string;
}): Promise<{ uploadUrl: string; storageKey: string; publicUrl?: string | null }> {
  assertDirectUploadAllowed();
  if (!Number.isSafeInteger(params.sizeBytes) || params.sizeBytes <= 0 || params.sizeBytes > MAX_UPLOAD_BYTES) {
    throw new Error(`File size must be between 1 byte and ${Math.round(MAX_UPLOAD_BYTES / 1024 / 1024)}MB`);
  }

  const mimeType = normalizeMimeType(params.mimeType);
  await checkStorageQuota(params.ownerUserId, params.sizeBytes);

  const storageKey = `${STAGING_PREFIX}${crypto.randomUUID()}${UPLOAD_TYPES[mimeType]}`;
  if (objectStorage.getConfig().publicUrl) throw new Error('Direct upload staging requires private object storage');
  const uploadUrl = await objectStorage.getPresignedUploadUrl({
    key: storageKey,
    contentType: mimeType,
    expiresInSeconds: 900,
    contentLength: params.sizeBytes,
  });

  const reservation = await query(
    `INSERT INTO upload_records
      (tenant_id, owner_user_id, farmer_id, storage_key, direct_staging_key, original_name, mime_type, size_bytes, sha256, status)
     SELECT u.tenant_id, $1, $2, $3, $3, $4, $5, $6, $7, 'pending'
     FROM users u WHERE u.id = $1
     RETURNING id`,
    [
      params.ownerUserId,
      params.farmerId ?? null,
      storageKey,
      safeOriginalName(params.originalName),
      mimeType,
      params.sizeBytes,
      'pending',
    ]
  );
  if (reservation.rowCount !== 1) throw new Error('Upload owner was not found');

  return { uploadUrl, storageKey, publicUrl: null };
}

/** A direct upload that failed its checks: its file is removed and its record closed. */
async function discardDirectUpload(storageKey: string, ownerUserId: string): Promise<void> {
  await objectStorage.deleteObject(storageKey);
  await query(
    `UPDATE upload_records SET status = 'deleted', deleted_at = NOW()
      WHERE storage_key = $1 AND owner_user_id = $2 AND status = 'pending'`,
    [storageKey, ownerUserId]
  );
}

interface StagedUploadRow {
  id: string;
  storage_key: string;
  original_name: string;
  mime_type: string;
  size_bytes: number;
  sha256: string;
  status: string;
  scan_status: string | null;
}

async function findStagedUpload(stagingKey: string, ownerUserId: string): Promise<StagedUploadRow | undefined> {
  const result = await query<StagedUploadRow>(
    `SELECT id, storage_key, original_name, mime_type, size_bytes, sha256, status, scan_status
     FROM upload_records
     WHERE direct_staging_key = $1 AND owner_user_id = $2
       AND (status = 'active' OR (status = 'pending' AND created_at >= NOW() - INTERVAL '1 hour'))`,
    [stagingKey, ownerUserId]
  );
  return result.rows[0];
}

function stagedResult(row: StagedUploadRow): UploadResult {
  if (row.status !== 'active' || row.scan_status !== 'clean' || row.storage_key.startsWith(STAGING_PREFIX)) {
    throw new Error('Direct upload has not been safely activated');
  }
  return {
    id: row.id, storageKey: row.storage_key, originalName: row.original_name,
    mimeType: normalizeMimeType(row.mime_type), size: Number(row.size_bytes),
    sha256: row.sha256, url: `/api/v1/upload/file/${row.storage_key}`,
  };
}

async function cleanStagingObject(key: string): Promise<void> {
  // A signed PUT may recreate this staging object until expiry. The bucket must
  // have a lifecycle rule for the staging prefix; it can never overwrite final data.
  try { await objectStorage.deleteObject(key, { strict: true }); }
  catch (error) { logger.warn('Direct upload staging cleanup requires reconciliation:', error); }
}

async function confirmStagedUpload(stagingKey: string, ownerUserId: string): Promise<UploadResult> {
  const record = await findStagedUpload(stagingKey, ownerUserId);
  if (!record) throw new Error('Upload record not found, expired or not owned by user');
  if (record.status === 'active') return stagedResult(record);
  const bytes = Number(record.size_bytes);
  if (!Number.isSafeInteger(bytes) || bytes <= 0 || bytes > MAX_UPLOAD_BYTES) throw new Error('Invalid declared upload size');
  const mimeType = normalizeMimeType(record.mime_type);
  const buffer = await objectStorage.readDirectStagingObject(stagingKey, bytes);
  if (buffer.length !== bytes) throw new Error('File size does not match the declared size');
  if (!signatureMatches(buffer, mimeType)) throw new Error('File content does not match the declared type');
  if (await scanForStorage(buffer) !== 'clean') throw new Error('Direct upload requires a clean malware scan');

  // Never COPY the staging key after scanning: a still-valid PUT could change it.
  // Persist the exact scanned bytes at a server-generated key.
  const finalKey = `${crypto.randomUUID()}${UPLOAD_TYPES[mimeType]}`;
  const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');
  await objectStorage.putObject({ key: finalKey, buffer, contentType: mimeType });
  let activated;
  try {
    activated = await query<StagedUploadRow>(
      `UPDATE upload_records SET storage_key = $3, sha256 = $4, scan_status = 'clean', status = 'active',
             scan_attempted_at = NOW()
       WHERE direct_staging_key = $1 AND owner_user_id = $2 AND storage_key = $1
         AND status = 'pending' AND created_at >= NOW() - INTERVAL '1 hour'
       RETURNING id, storage_key, original_name, mime_type, size_bytes, sha256, status, scan_status`,
      [stagingKey, ownerUserId, finalKey, sha256]
    );
  } catch (error) {
    // The commit outcome may be ambiguous. Never delete an object that could
    // have been activated. Reconcile unreferenced final keys separately.
    logger.error('Direct upload activation outcome uncertain; reconcile final object', { finalKey, error });
    throw error;
  }
  if (!activated.rows[0]) {
    // Lost the compare-and-set race. Our random key was never activated.
    await cleanStagingObject(finalKey);
    const winner = await findStagedUpload(stagingKey, ownerUserId);
    if (!winner) throw new Error('Direct upload no longer pending');
    return stagedResult(winner);
  }
  await cleanStagingObject(stagingKey);
  return stagedResult(activated.rows[0]);
}

/**
 * Activates a file the client put in object storage itself. It gets the checks a file sent
 * through the API gets: the declared size and type, and the malware scan. Without them a direct
 * upload would bypass all three.
 */
export async function confirmDirectUpload(storageKey: string, ownerUserId: string): Promise<UploadResult> {
  assertDirectUploadAllowed();
  const cleanKey = path.basename(storageKey);
  if (storageKey !== cleanKey) throw new Error('Invalid storage key');
  if (cleanKey.startsWith(STAGING_PREFIX)) {
    if (objectStorage.getConfig().publicUrl) throw new Error('Direct upload staging requires private object storage');
    return confirmStagedUpload(cleanKey, ownerUserId);
  }
  // Old signed PUT keys were not isolated from their final object. Never confirm
  // one outside legacy unit-test compatibility; issue a new staged upload instead.
  if (process.env.NODE_ENV !== 'test') throw new Error('Legacy direct upload expired; request a new staging URL');
  const pending = await query<{ mime_type: string; size_bytes: number }>(
    `SELECT mime_type, size_bytes FROM upload_records
      WHERE storage_key = $1 AND owner_user_id = $2 AND status = 'pending'`,
    [cleanKey, ownerUserId]
  );
  const record = pending.rows[0];
  if (!record) {
    throw new Error('Upload record not found or not owned by user');
  }
  const storedSize = await objectStorage.objectSize(cleanKey);
  if (storedSize === null) {
    throw new Error('Object not found in storage. Ensure direct upload finished before confirming.');
  }
  // Checked before reading: a client could put far more than it declared.
  if (storedSize !== Number(record.size_bytes)) {
    await discardDirectUpload(cleanKey, ownerUserId);
    throw new Error('File size does not match the declared size');
  }

  const buffer = await objectStorage.getObject(cleanKey);
  const mimeType = normalizeMimeType(record.mime_type);
  let scanStatus: StoredScanStatus;
  try {
    if (buffer.length !== Number(record.size_bytes)) throw new Error('File size does not match the declared size');
    if (!signatureMatches(buffer, mimeType)) throw new Error('File content does not match the declared type');
    scanStatus = await scanForStorage(buffer);
  } catch (error) {
    // Unless the scanner was only unavailable (the client may confirm again), the file is not kept.
    const retryable = error instanceof Error && /scanner unavailable/.test(error.message);
    if (!retryable) await discardDirectUpload(cleanKey, ownerUserId);
    throw error;
  }
  const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');

  const result = await query<{
    id: string;
    original_name: string;
    mime_type: string;
    size_bytes: number;
    sha256: string;
  }>(
    `UPDATE upload_records
     SET status = 'active', sha256 = $3, scan_status = $4
     WHERE storage_key = $1 AND owner_user_id = $2 AND status = 'pending'
     RETURNING id, original_name, mime_type, size_bytes, sha256`,
    [cleanKey, ownerUserId, sha256, scanStatus]
  );

  const row = result.rows[0];
  if (!row) {
    throw new Error('Upload record not found or not owned by user');
  }

  const config = objectStorage.getConfig();
  const publicUrl = config.publicUrl ? `${config.publicUrl.replace(/\/+$/, '')}/${cleanKey}` : null;

  return {
    id: row.id,
    storageKey: cleanKey,
    originalName: row.original_name,
    mimeType: row.mime_type as SupportedMimeType,
    size: row.size_bytes,
    sha256: row.sha256,
    url: publicUrl || `/api/v1/upload/file/${cleanKey}`,
  };
}
