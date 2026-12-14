import { trustedWriteEvidenceSql, assertWriteEvidenceIsolation } from '@/services/uploadWriteEvidencePrivileges';
import crypto from 'crypto';
import path from 'path';
import { query, withTransaction } from '@/services/databaseService';
import type { PoolClient } from 'pg';
import { logger } from '@/utils/logger';
import { scanForStorage } from '@/services/malwareScanService';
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

async function checkStorageQuota(ownerUserId: string, incomingBytes: number, client?: PoolClient): Promise<void> {
  const sql = 'SELECT COALESCE(SUM(size_bytes), 0) AS used FROM upload_records WHERE owner_user_id = $1 AND status <> ALL($2::text[])';
  const params = [ownerUserId, ['deleted', 'missing']];
  type Usage = { used: string | number | null };
  const usage = client ? await client.query<Usage>(sql, params) : await query<Usage>(sql, params);
  const used = Number(usage.rows[0]?.used ?? 0);
  if (!Number.isSafeInteger(used) || used < 0 || !Number.isSafeInteger(USER_QUOTA_BYTES) || USER_QUOTA_BYTES <= 0) {
    throw new Error('Storage quota could not be verified');
  }
  if (used + incomingBytes > USER_QUOTA_BYTES) {
    throw new Error(
      `Storage quota exceeded (${Math.round(used / 1024 / 1024)} MB of ${Math.round(USER_QUOTA_BYTES / 1024 / 1024)} MB used). Delete old uploads to free space.`
    );
  }
}

/** Serialize all application upload-record creation paths for the same owner.
 * The quota read is a separate READ COMMITTED statement after the owner lock,
 * so it observes reservations committed by a preceding concurrent writer.
 * No cloud or scanner calls are performed while the DB lock is held.
 */
async function withUploadQuota<T>(
  ownerUserId: string, incomingBytes: number, quotaExempt: boolean,
  write: (client: PoolClient) => Promise<T>,
  farmerId?: string,
  onCommitAttempt?: () => void,
): Promise<T> {
  return withTransaction(async client => {
    await client.query('SET TRANSACTION ISOLATION LEVEL READ COMMITTED');
    const owner = await client.query('SELECT id FROM users WHERE id = $1 AND is_active IS TRUE FOR UPDATE', [ownerUserId]);
    if (owner.rowCount !== 1) throw new Error('Upload owner was not found');
    if (!quotaExempt) await checkStorageQuota(ownerUserId, incomingBytes, client);
    // Farmer erasure locks this same row. The insert must occur while the
    // farmer is still active, so a concurrent erasure either sees the new
    // upload or prevents creation after anonymisation.
    if (farmerId) {
      const farmer = await client.query('SELECT id FROM farmers WHERE id = $1 AND is_active IS TRUE FOR UPDATE', [farmerId]);
      if (farmer.rowCount !== 1) throw new Error('Upload farmer is no longer active');
    }
    return write(client);
  }, onCommitAttempt);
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

  // Reserve quota, identity and the independent write intent before any bytes
  // can reach storage. The non-readable row lets erasure discover this upload.
  const row = await withUploadQuota(input.ownerUserId, input.buffer.length, Boolean(input.quotaExempt), async client => {
    const result = await client.query<{ id: string }>(
      `INSERT INTO upload_records
        (tenant_id, owner_user_id, farmer_id, storage_key, original_name, mime_type, size_bytes, sha256, scan_status, status)
       SELECT u.tenant_id, $1, $2, $3, $4, $5, $6, $7, $8, 'server_pending'
       FROM users u WHERE u.id = $1 AND u.is_active IS TRUE
       RETURNING id`,
      [input.ownerUserId, input.farmerId ?? null, storageKey, safeOriginalName(input.originalName),
        mimeType, input.buffer.length, sha256, scanStatus]
    );
    const inserted = result.rows[0];
    if (!inserted) throw new Error('Upload owner was not found');
    const intent = await client.query(
      `INSERT INTO upload_promotion_intents(final_key,upload_id,sha256,kind)
       VALUES ($1,$2,$3,'standard')`, [storageKey, inserted.id, sha256]);
    if (intent.rowCount !== 1) throw new Error('Standard upload intent was not recorded');
    return inserted;
  }, input.farmerId);
  // A failure or lost acknowledgement leaves a durable writing intent. A
  // conditional refusal is not permission to delete a possibly foreign object.
  const stored = await objectStorage.putObject({
    key: storageKey, buffer: input.buffer, contentType: mimeType, createOnly: true,
  });
  const marked = await query(
    `UPDATE upload_promotion_intents SET state='written',written_at=NOW()
      WHERE final_key=$1 AND upload_id=$2 AND kind='standard' AND state='writing'`,
    [storageKey, row.id]);
  if (marked.rowCount !== 1) throw new Error('Standard upload write intent ownership lost');
  const activated = await withTransaction(async client => {
    const result = await client.query(
      `UPDATE upload_records ur SET status='active'
        WHERE ur.id=$1 AND ur.storage_key=$2 AND ur.status='server_pending'
          AND EXISTS (SELECT 1 FROM users u WHERE u.id=ur.owner_user_id AND u.is_active IS TRUE)
          AND (ur.farmer_id IS NULL OR EXISTS (SELECT 1 FROM farmers f WHERE f.id=ur.farmer_id AND f.is_active IS TRUE))`,
      [row.id, storageKey]);
    const settled = result.rowCount === 1
      ? await client.query("DELETE FROM upload_promotion_intents WHERE final_key=$1 AND upload_id=$2 AND kind='standard' AND state='written'", [storageKey, row.id])
      : await client.query("UPDATE upload_promotion_intents SET state='purge_pending' WHERE final_key=$1 AND upload_id=$2 AND kind='standard' AND state='written'", [storageKey, row.id]);
    if (settled.rowCount !== 1) throw new Error('Standard upload intent ownership lost');
    return result.rowCount === 1;
  });
  if (!activated) throw new Error('Upload no longer authorized for activation');
  return {
    id: row.id, storageKey, originalName: safeOriginalName(input.originalName), mimeType,
    size: input.buffer.length, sha256,
    url: process.env.NODE_ENV === 'production' ? `/api/v1/upload/file/${storageKey}` : stored.url,
  };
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

// Read the current account and farmer assignment from the database, not the
// role/tenant snapshot taken when a URL was issued. Only the system admin may
// access a farmer across organisations; other admins must share its tenant.
// The SQL fragment only accepts these two internal, fixed expressions.
function directFarmerScope(farmer: '$2::uuid' | 'ur.farmer_id'): string {
  return `(${farmer} IS NULL OR EXISTS (
    SELECT 1 FROM farmers f WHERE f.id = ${farmer}
      AND f.is_active IS TRUE AND f.is_demo IS NOT TRUE
      AND ((u.role = 'admin' AND u.is_system_admin IS TRUE)
        OR (u.tenant_id IS NOT NULL AND u.tenant_id = f.tenant_id AND (
          u.role = 'admin'
          OR (u.role IN ('extension_officer', 'agent') AND f.assigned_officer_id = u.id)
          OR (u.role = 'regional_manager' AND u.region IS NOT NULL AND u.region = f.region)
          OR (u.role = 'farmer' AND f.user_id = u.id)
        )))
  ))`;
}

const DIRECT_ACCOUNT_SCOPE = `u.is_active IS TRUE AND u.is_demo IS NOT TRUE
  AND u.role IN ('admin', 'extension_officer', 'agent', 'regional_manager', 'farmer')`;
const CURRENT_RESERVATION_SCOPE = `EXISTS (
  SELECT 1 FROM users u WHERE u.id = ur.owner_user_id
    AND ${DIRECT_ACCOUNT_SCOPE}
    AND u.tenant_id IS NOT DISTINCT FROM ur.tenant_id
    AND ${directFarmerScope('ur.farmer_id')}
)`;
async function assertDirectUploadAllowed(): Promise<void> {
  if (process.env.NODE_ENV === 'production' &&
      (process.env.DIRECT_UPLOAD_STAGING_ENABLED !== 'true' ||
       process.env.DIRECT_UPLOAD_PRIVATE_BUCKET_VERIFIED !== 'true' ||
       process.env.DIRECT_UPLOAD_WRITE_BARRIER_WORKFLOW_VERIFIED !== 'true' ||
       objectStorage.getConfig().publicUrl)) {
    throw new Error('Direct uploads are temporarily unavailable in production; use the standard upload endpoint.');
  }
  await assertWriteEvidenceIsolation();
}

export async function createDirectUploadPresign(params: {
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  ownerUserId: string;
  farmerId?: string;
}): Promise<{ uploadUrl: string; storageKey: string; publicUrl?: string | null }> {
  await assertDirectUploadAllowed();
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

  const reservation = await withUploadQuota(params.ownerUserId, params.sizeBytes, false, client => client.query(
    `INSERT INTO upload_records
      (tenant_id, owner_user_id, farmer_id, storage_key, direct_staging_key, original_name, mime_type, size_bytes, sha256, status)
     SELECT u.tenant_id, $1, $2, $3, $3, $4, $5, $6, $7, 'pending'
     FROM users u WHERE u.id = $1 AND ${DIRECT_ACCOUNT_SCOPE}
       AND ${directFarmerScope('$2::uuid')}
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
  ), params.farmerId);
  if (reservation.rowCount !== 1) throw new Error('Direct upload reservation not authorized');

  return { uploadUrl, storageKey, publicUrl: null };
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
     FROM upload_records ur
     WHERE direct_staging_key = $1 AND owner_user_id = $2
       AND (status = 'active' OR (status = 'pending' AND created_at >= NOW() - INTERVAL '1 hour'))
       AND ${CURRENT_RESERVATION_SCOPE}`,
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

/** Allocate a permanent key and durable intent while the scoped reservation is locked. */
async function reservePromotion(recordId: string, stagingKey: string, ownerUserId: string, finalKey: string, sha256: string): Promise<boolean> {
  return withTransaction(async client => {
    const locked = await client.query(
      `SELECT id FROM upload_records ur
        WHERE id = $1 AND direct_staging_key = $2 AND owner_user_id = $3
          AND status = 'pending' AND storage_key = $2
          AND created_at >= NOW() - INTERVAL '1 hour' AND ${CURRENT_RESERVATION_SCOPE}
        FOR UPDATE`,
      [recordId, stagingKey, ownerUserId]
    );
    if (locked.rowCount !== 1) return false;
    await client.query('INSERT INTO upload_object_keys(storage_key) VALUES ($1)', [finalKey]);
    await client.query(
      `INSERT INTO upload_promotion_intents(final_key, upload_id, sha256) VALUES ($1,$2,$3)`,
      [finalKey, recordId, sha256]
    );
    return true;
  });
}

/** Activation and retirement of the intent are atomic. A losing promotion remains durable. */
async function activatePromotion(recordId: string, stagingKey: string, ownerUserId: string, finalKey: string, sha256: string): Promise<StagedUploadRow | undefined> {
  return withTransaction(async client => {
    const activated = await client.query<StagedUploadRow>(
      `UPDATE upload_records ur SET storage_key = $3, sha256 = $4, scan_status = 'clean', status = 'active',
             scan_attempted_at = NOW()
       WHERE direct_staging_key = $1 AND owner_user_id = $2 AND storage_key = $1
         AND status = 'pending' AND created_at >= NOW() - INTERVAL '1 hour'
         AND ${CURRENT_RESERVATION_SCOPE}
       RETURNING id, storage_key, original_name, mime_type, size_bytes, sha256, status, scan_status`,
      [stagingKey, ownerUserId, finalKey, sha256]
    );
    const settled = activated.rows[0]
      ? await client.query("DELETE FROM upload_promotion_intents WHERE final_key=$1 AND upload_id=$2 AND state='written'", [finalKey, recordId])
      : await client.query("UPDATE upload_promotion_intents SET state='purge_pending' WHERE final_key=$1 AND upload_id=$2 AND state='written'", [finalKey, recordId]);
    if (settled.rowCount !== 1) throw new Error('Promotion intent ownership lost');
    return activated.rows[0];
  });
}

async function promoteScannedBytes(record: StagedUploadRow, stagingKey: string, ownerUserId: string, buffer: Buffer, mimeType: SupportedMimeType): Promise<StagedUploadRow | undefined> {
  const finalKey = `${crypto.randomUUID()}${UPLOAD_TYPES[mimeType]}`;
  const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');
  if (!(await reservePromotion(record.id, stagingKey, ownerUserId, finalKey, sha256))) return undefined;
  // A crash or uncertain transport acknowledgement leaves the precommitted
  // writing intent intact. No untracked key may reach the storage provider.
  await objectStorage.putObject({ key: finalKey, buffer, contentType: mimeType, createOnly: true });
  const marked = await query(
    `UPDATE upload_promotion_intents SET state='written', written_at=NOW()
      WHERE final_key=$1 AND upload_id=$2 AND state='writing'`, [finalKey, record.id]);
  if (marked.rowCount !== 1) throw new Error('Promotion write intent ownership lost');
  try {
    return await activatePromotion(record.id, stagingKey, ownerUserId, finalKey, sha256);
  } catch (error) {
    // The transaction may have committed; never remove a potentially live key.
    logger.error('Direct upload activation outcome uncertain; durable promotion intent will reconcile', { finalKey, error });
    throw error;
  }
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
  // Never COPY the staging key after scanning. Promote exactly the scanned bytes.
  const activated = await promoteScannedBytes(record, stagingKey, ownerUserId, buffer, mimeType);
  if (!activated) {
    const winner = await findStagedUpload(stagingKey, ownerUserId);
    if (!winner) throw new Error('Direct upload no longer pending');
    return stagedResult(winner);
  }
  await cleanStagingObject(stagingKey);
  return stagedResult(activated);
}

/** Confirm only staged direct uploads; legacy keys may still be client-writable. */
export async function confirmDirectUpload(storageKey: string, ownerUserId: string): Promise<UploadResult> {
  await assertDirectUploadAllowed();
  if (storageKey !== path.basename(storageKey) || !storageKey.startsWith(STAGING_PREFIX)) {
    throw new Error('Legacy or invalid direct upload key; request a new staging URL');
  }
  if (objectStorage.getConfig().publicUrl) throw new Error('Direct upload staging requires private object storage');
  return confirmStagedUpload(storageKey, ownerUserId);
}

/** Reclaim expired unactivated reservations only after independent write-quiescence evidence. */
export async function cleanupExpiredStagedUploads(limit = 50): Promise<number> {
  if (!objectStorage.isCloudConfigured()) return 0;
  const { rows } = await query<{ id: string; storage_key: string }>(
    `SELECT id, storage_key FROM upload_records
     WHERE status = 'pending' AND storage_key = client_write_key
       AND (direct_staging_key = storage_key OR direct_staging_key IS NULL)
       AND created_at < NOW() - INTERVAL '1 hour'
       AND NOT EXISTS (SELECT 1 FROM upload_promotion_intents p WHERE p.upload_id = upload_records.id)
       AND EXISTS (SELECT 1 FROM upload_client_write_barriers b
         WHERE b.storage_key = upload_records.client_write_key
           AND ${trustedWriteEvidenceSql()}
           AND b.verified_at >= upload_records.created_at + INTERVAL '1 hour'
           AND b.verified_at <= NOW())
     ORDER BY purge_attempted_at ASC NULLS FIRST, created_at ASC, id LIMIT $1`,
    [limit]
  );
  let cleaned = 0;
  for (const row of rows) {
    try {
      const attempt = await query(
        `UPDATE upload_records SET purge_attempted_at = NOW()
         WHERE id = $1 AND storage_key = $2 AND client_write_key = $2
           AND status = 'pending' AND created_at < NOW() - INTERVAL '1 hour'
           AND NOT EXISTS (SELECT 1 FROM upload_promotion_intents p WHERE p.upload_id = upload_records.id)`,
        [row.id, row.storage_key]
      );
      if (!attempt.rowCount) continue;
      await objectStorage.deleteObject(row.storage_key, { strict: true });
      const result = await query(
        `UPDATE upload_records SET status = 'deleted', deleted_at = NOW(), purge_confirmed_at = NOW()
         WHERE id = $1 AND storage_key = $2 AND client_write_key = $2
           AND status = 'pending' AND created_at < NOW() - INTERVAL '1 hour'
           AND NOT EXISTS (SELECT 1 FROM upload_promotion_intents p WHERE p.upload_id = upload_records.id)`,
        [row.id, row.storage_key]
      );
      cleaned += result.rowCount;
    } catch (error) {
      // Do not free quota/claim deletion until storage removal is confirmed.
      logger.warn('Expired direct upload cleanup failed; will retry', { uploadId: row.id, error });
    }
  }
  return cleaned;
}
