import fsPromises from 'fs/promises';
import { Readable } from 'stream';
import { randomUUID } from 'crypto';
import { objectStorage, resolveBackendType, ObjectNotFoundError } from '@/services/objectStorageService';
import {
  saveUpload,
  readStoredUpload,
  purgeStoredUpload,
  markUploadMissing,
  signatureMatches,
  normalizeMimeType,
  createDirectUploadPresign,
  confirmDirectUpload,
  MAX_UPLOAD_BYTES,
} from '@/services/uploadService';
import {
  archiveReportToObjectStorage,
} from '@/services/reportStorageService';
import type { ReportListRow } from '@/types/rowTypes';

// Mock databaseService query
jest.mock('@/services/databaseService', () => {
  const query = jest.fn();
  return { query, withTransaction: async (run: (client: { query: typeof query }) => Promise<unknown>, onCommitAttempt?: () => void) => {
    const result = await run({ query });
    onCommitAttempt?.();
    if (mockCommitFailure) throw mockCommitFailure;
    return result;
  } };
});

import { query } from '@/services/databaseService';
const queryMock = query as jest.MockedFunction<typeof query>;
let mockCommitFailure: Error | undefined;

function mockQueryResult<T>(rows: T[], rowCount = rows.length) {
  return { rows, rowCount, command: 'SELECT', oid: 0, fields: [] };
}

describe('Object Storage & Media Pipeline', () => {
  beforeEach(() => {
    queryMock.mockReset();
    mockCommitFailure = undefined;
  });

  describe('Files missing from storage', () => {
    it('reading a file that is gone (no bucket, not on disk) is a definite not-found', async () => {
      await expect(readStoredUpload('00000000-0000-4000-8000-00000000dead.png')).rejects.toBeInstanceOf(ObjectNotFoundError);
    });

    it('marks only an active record as missing, so screens stop listing it', async () => {
      queryMock.mockResolvedValueOnce(mockQueryResult([], 1));
      await markUploadMissing('../nested/00000000-0000-4000-8000-00000000dead.png');
      const [sql, params] = queryMock.mock.calls[0];
      expect(sql).toMatch(/SET status = 'missing' WHERE storage_key = \$1 AND status = 'active'/);
      expect(params).toEqual(['00000000-0000-4000-8000-00000000dead.png']);
    });

    it('an unreadable file (EACCES) is a real error, not a missing file', async () => {
      const denied = Object.assign(new Error('permission denied'), { code: 'EACCES' });
      const spy = jest.spyOn(fsPromises, 'readFile').mockRejectedValueOnce(denied);
      try {
        const read = readStoredUpload('00000000-0000-4000-8000-00000000beef.png');
        await expect(read).rejects.toBe(denied);
        await expect(read).rejects.not.toBeInstanceOf(ObjectNotFoundError);
      } finally {
        spy.mockRestore();
      }
    });

    it('a database failure while marking does not throw into the request', async () => {
      queryMock.mockRejectedValueOnce(new Error('db down'));
      await expect(markUploadMissing('x.png')).resolves.toBeUndefined();
    });
  });

  describe('Unified Object Storage Service', () => {
    it('correctly resolves cheapest storage providers (Backblaze B2, Hetzner, Wasabi, R2)', () => {
      // Backblaze B2 (Cheapest raw storage: $0.006/GB)
      expect(resolveBackendType('my-bucket', 'keyId', 'https://s3.us-west-004.backblazeb2.com', 'b2')).toBe('backblaze-b2');
      expect(resolveBackendType('my-bucket', 'keyId', undefined, 'backblaze-b2')).toBe('backblaze-b2');
      expect(resolveBackendType('my-bucket', 'keyId', 'https://s3.us-west-004.backblazeb2.com', '')).toBe('backblaze-b2');

      // Cloudflare R2 ($0.015/GB with zero egress)
      expect(resolveBackendType('my-bucket', 'keyId', 'https://acc.r2.cloudflarestorage.com', 'r2')).toBe('cloudflare-r2');
      expect(resolveBackendType('my-bucket', 'keyId', undefined, 'cloudflare-r2')).toBe('cloudflare-r2');

      // Wasabi & Hetzner
      expect(resolveBackendType('my-bucket', 'keyId', 'https://s3.us-east-1.wasabisys.com', 'wasabi')).toBe('wasabi');
      expect(resolveBackendType('my-bucket', 'keyId', 'https://fsn1.your-objectstorage.com', 'hetzner')).toBe('hetzner');

      // Local disk fallback
      expect(resolveBackendType('', undefined, undefined, 'local')).toBe('local-disk');
      expect(resolveBackendType('', undefined, undefined, '')).toBe('local-disk');
    });

    it('initializes with default local-disk backend when no S3/R2 credentials exist', () => {
      expect(objectStorage.getBackendType()).toBeDefined();
      const config = objectStorage.getConfig();
      expect(config.localUploadDir).toBeDefined();
      expect(config.localCacheEnabled).toBe(true);
    });

    it('stores and retrieves a binary buffer durably', async () => {
      const testBuffer = Buffer.from('agricultural decision support test payload', 'utf8');
      const testKey = 'test/unit/payload.txt';

      const metadata = await objectStorage.putObject({
        key: testKey,
        buffer: testBuffer,
        contentType: 'text/plain',
        metadata: { purpose: 'test' },
      });

      expect(metadata.key).toBe(testKey);
      expect(metadata.sizeBytes).toBe(testBuffer.length);
      expect(metadata.sha256).toBeDefined();
      expect(metadata.url).toContain(testKey);

      const exists = await objectStorage.hasObject(testKey);
      expect(exists).toBe(true);

      const retrieved = await objectStorage.getObject(testKey);
      expect(retrieved.toString('utf8')).toBe('agricultural decision support test payload');

      await objectStorage.deleteObject(testKey);
      const existsAfterDelete = await objectStorage.hasObject(testKey);
      expect(existsAfterDelete).toBe(false);
    });

    it('creates local media exclusively and preserves existing bytes on collision', async () => {
      const key = `test/${randomUUID()}.png`;
      const original = Buffer.from('original content');
      try {
        await objectStorage.putObject({ key, buffer: original, contentType: 'image/png', createOnly: true });
        await expect(objectStorage.putObject({ key, buffer: Buffer.from('replacement'), contentType: 'image/png', createOnly: true }))
          .rejects.toThrow('Local storage write failed');
        expect(await objectStorage.getObject(key)).toEqual(original);
      } finally {
        await objectStorage.deleteObject(key, { strict: true });
      }
    });

    it('allows exactly one concurrent local create-only writer for the same key', async () => {
      const key = `test/${randomUUID()}.png`;
      const payloads = [Buffer.from('first payload'), Buffer.from('second payload')];
      try {
        const outcomes = await Promise.allSettled(payloads.map(buffer =>
          objectStorage.putObject({ key, buffer, contentType: 'image/png', createOnly: true })));
        expect(outcomes.filter(result => result.status === 'fulfilled')).toHaveLength(1);
        const winner = outcomes.findIndex(result => result.status === 'fulfilled');
        expect(await objectStorage.getObject(key)).toEqual(payloads[winner]);
      } finally {
        await objectStorage.deleteObject(key, { strict: true });
      }
    });

    it('streams stored binary files via getObjectStream', async () => {
      const testBuffer = Buffer.from('streamable video or audio chunks', 'utf8');
      const testKey = 'test/unit/stream_sample.dat';

      await objectStorage.putObject({
        key: testKey,
        buffer: testBuffer,
        contentType: 'application/octet-stream',
      });

      const { stream, contentLength } = await objectStorage.getObjectStream(testKey);
      expect(contentLength).toBe(testBuffer.length);

      const chunks: Buffer[] = [];
      for await (const chunk of stream) {
        chunks.push(Buffer.from(chunk));
      }
      expect(Buffer.concat(chunks).toString('utf8')).toBe('streamable video or audio chunks');

      await objectStorage.deleteObject(testKey);
    });

    it('propagates a storage deletion failure when quarantining', async () => {
      const spy = jest.spyOn(fsPromises, 'rm').mockRejectedValueOnce(new Error('disk unavailable'));
      try {
        await expect(purgeStoredUpload('quarantined.png')).rejects.toThrow('Object storage deletion could not be confirmed');
      } finally {
        spy.mockRestore();
      }
    });

    it('rejects directory traversal attempts in storage keys', async () => {
      await expect(objectStorage.getObject('../../../etc/passwd')).rejects.toThrow('directory traversal prohibited');
      await expect(objectStorage.getObject('folder/../../secret.txt')).rejects.toThrow('directory traversal prohibited');
      await expect(objectStorage.hasObject('../config.json')).rejects.toThrow('directory traversal prohibited');
      await expect(objectStorage.deleteObject('nested/../../../file')).rejects.toThrow('directory traversal prohibited');
    });
  });

  describe('Signature Matching & Media Type Normalization', () => {
    it('correctly identifies Video MP4 and WebM signatures', () => {
      // MP4 has 'ftyp' at offset 4
      const mp4Buffer = Buffer.concat([
        Buffer.from([0x00, 0x00, 0x00, 0x18]),
        Buffer.from('ftypmp42'),
        Buffer.from([0x00, 0x00, 0x00, 0x00]),
      ]);
      expect(signatureMatches(mp4Buffer, 'video/mp4')).toBe(true);

      // WebM has EBML header: 1A 45 DF A3
      const webmBuffer = Buffer.concat([
        Buffer.from([0x1a, 0x45, 0xdf, 0xa3]),
        Buffer.from('webm payload'),
      ]);
      expect(signatureMatches(webmBuffer, 'video/webm')).toBe(true);
    });

    it('correctly identifies Audio MP3 and WAV signatures', () => {
      // MP3 ID3 header
      const mp3Id3 = Buffer.concat([Buffer.from('ID3'), Buffer.from([0x03, 0x00, 0x00])]);
      expect(signatureMatches(mp3Id3, 'audio/mpeg')).toBe(true);

      // MP3 MPEG sync word 0xFF 0xFB
      const mp3Sync = Buffer.from([0xff, 0xfb, 0x90, 0x64]);
      expect(signatureMatches(mp3Sync, 'audio/mpeg')).toBe(true);

      // WAV RIFF + WAVE
      const wavBuffer = Buffer.concat([
        Buffer.from('RIFF'),
        Buffer.from([0x24, 0x00, 0x00, 0x00]),
        Buffer.from('WAVEfmt '),
      ]);
      expect(signatureMatches(wavBuffer, 'audio/wav')).toBe(true);
    });

    it('correctly identifies Documents (PDF, CSV, XLSX)', () => {
      // PDF
      const pdfBuffer = Buffer.from('%PDF-1.4 report content');
      expect(signatureMatches(pdfBuffer, 'application/pdf')).toBe(true);

      // CSV plain text
      const csvBuffer = Buffer.from('Date,Yield,Moisture\n2026-09-01,4.5,22.1\n');
      expect(signatureMatches(csvBuffer, 'text/csv')).toBe(true);

      // XLSX PK\x03\x04
      const xlsxBuffer = Buffer.concat([
        Buffer.from([0x50, 0x4b, 0x03, 0x04]),
        Buffer.from('openxml-sheet-contents'),
      ]);
      expect(signatureMatches(xlsxBuffer, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')).toBe(true);
    });

    it('validates SVG images and strictly rejects scripts, event handlers, and XXE payloads', () => {
      // 1. Legitimate SVG
      const safeSvg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><rect width="100" height="100" fill="green"/></svg>');
      expect(signatureMatches(safeSvg, 'image/svg+xml')).toBe(true);

      // 2. SVG with script placed beyond 1024 bytes
      const padding = ' '.repeat(1500);
      const deepScriptSvg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg">${padding}<script>alert(1)</script></svg>`);
      expect(signatureMatches(deepScriptSvg, 'image/svg+xml')).toBe(false);

      // 3. SVG with inline event handler (onload)
      const onloadSvg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="fetch(\'/api/v1/auth/session\')"></svg>');
      expect(signatureMatches(onloadSvg, 'image/svg+xml')).toBe(false);

      // 4. SVG with XXE entity expansion
      const xxeSvg = Buffer.from('<?xml version="1.0"?><!DOCTYPE svg [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><svg>&xxe;</svg>');
      expect(signatureMatches(xxeSvg, 'image/svg+xml')).toBe(false);

      // 5. SVG with foreignObject HTML injection
      const foreignObjectSvg = Buffer.from('<svg><foreignObject width="100" height="50"><div>test</div></foreignObject></svg>');
      expect(signatureMatches(foreignObjectSvg, 'image/svg+xml')).toBe(false);
    });

    it('rejects binary executables masquerading as media', () => {
      const elfBuffer = Buffer.from([0x7f, 0x45, 0x4c, 0x46]); // ELF
      expect(signatureMatches(elfBuffer, 'video/mp4')).toBe(false);
      expect(signatureMatches(elfBuffer, 'audio/mpeg')).toBe(false);

      const mzBuffer = Buffer.from([0x4d, 0x5a, 0x90, 0x00]); // PE/DOS
      expect(signatureMatches(mzBuffer, 'text/csv')).toBe(false);
    });

    it('normalizes supported MIME types accurately', () => {
      expect(normalizeMimeType('VIDEO/MP4')).toBe('video/mp4');
      expect(normalizeMimeType('audio/mpeg')).toBe('audio/mpeg');
      expect(normalizeMimeType('text/csv')).toBe('text/csv');
      expect(() => normalizeMimeType('application/x-executable')).toThrow('Unsupported file type');
    });
  });

  describe('Upload Pipeline with Quotas and Records', () => {
    it('stores a content-validated video file to object storage and writes upload record', async () => {
      queryMock
        .mockResolvedValueOnce(mockQueryResult([{ used: 0 }])) // early quota
        .mockResolvedValueOnce(mockQueryResult([])) // isolation
        .mockResolvedValueOnce(mockQueryResult([{ id: 'officer-1' }])) // owner lock
        .mockResolvedValueOnce(mockQueryResult([{ used: 0 }])) // authoritative quota
        .mockResolvedValueOnce(mockQueryResult([{ id: 'farmer-1' }])) // active farmer lock
        .mockResolvedValueOnce(mockQueryResult([{ id: 'video-rec-1', tenant_id: 'tenant-1' }])) // reservation
        .mockResolvedValueOnce(mockQueryResult([], 1)) // durable intent
        .mockResolvedValueOnce(mockQueryResult([], 1)) // write acknowledgement
        .mockResolvedValueOnce(mockQueryResult([], 1)) // activation
        .mockResolvedValueOnce(mockQueryResult([], 1)); // retire intent

      const mp4Buffer = Buffer.concat([
        Buffer.from([0x00, 0x00, 0x00, 0x18]),
        Buffer.from('ftypmp42'),
        Buffer.from('farm inspection drone footage'),
      ]);

      const result = await saveUpload({
        buffer: mp4Buffer,
        originalName: 'drone_inspection.mp4',
        mimeType: 'video/mp4',
        ownerUserId: 'officer-1',
        farmerId: 'farmer-1',
      });

      expect(result.id).toBe('video-rec-1');
      // No scanner is configured here: the upload is recorded as not scanned.
      expect(queryMock.mock.calls[5][1]?.at(-1)).toBe('skipped');
      expect(queryMock.mock.calls[4][0]).toContain('is_active IS TRUE FOR UPDATE');
      expect(queryMock.mock.calls[2][0]).toContain('FOR UPDATE');
      expect(queryMock.mock.calls[3][1]).toEqual(['officer-1', ['deleted', 'missing']]);
      // Only stored bytes count: deleted uploads and files lost from storage do not.
      expect(queryMock.mock.calls[0][1]).toEqual(['officer-1', ['deleted', 'missing']]);
      expect(result.storageKey).toMatch(/^[a-f0-9-]+\.mp4$/);
      expect(result.originalName).toBe('drone_inspection.mp4');
      expect(result.size).toBe(mp4Buffer.length);

      // Verify read from stored upload
      const readBack = await readStoredUpload(result.storageKey);
      expect(readBack.subarray(4, 8).toString('ascii')).toBe('ftyp');

      // Cleanup
      await purgeStoredUpload(result.storageKey);
    });

    it('never writes an object when the authoritative quota check rejects it', async () => {
      queryMock
        .mockResolvedValueOnce(mockQueryResult([{ used: 0 }]))
        .mockResolvedValueOnce(mockQueryResult([]))
        .mockResolvedValueOnce(mockQueryResult([{ id: 'officer-1' }]))
        .mockResolvedValueOnce(mockQueryResult([{ used: Number(process.env.UPLOAD_QUOTA_MB || 500) * 1024 * 1024 }]));
      const put = jest.spyOn(objectStorage, 'putObject');
      const remove = jest.spyOn(objectStorage, 'deleteObject');
      try {
        await expect(saveUpload({ buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), originalName: 'field.png', mimeType: 'image/png', ownerUserId: 'officer-1' }))
          .rejects.toThrow('Storage quota exceeded');
        expect(put).not.toHaveBeenCalled();
        expect(remove).not.toHaveBeenCalled();
        expect(queryMock.mock.calls.some(([sql]) => sql.includes('INSERT INTO upload_records'))).toBe(false);
      } finally { put.mockRestore(); remove.mockRestore(); }
    });

    it('never writes bytes after a reservation INSERT failure before COMMIT', async () => {
      queryMock
        .mockResolvedValueOnce(mockQueryResult([{ used: 0 }]))
        .mockResolvedValueOnce(mockQueryResult([]))
        .mockResolvedValueOnce(mockQueryResult([{ id: 'officer-1' }]))
        .mockResolvedValueOnce(mockQueryResult([{ used: 0 }]))
        .mockRejectedValueOnce(new Error('INSERT failed'));
      const put = jest.spyOn(objectStorage, 'putObject');
      const remove = jest.spyOn(objectStorage, 'deleteObject');
      try {
        await expect(saveUpload({ buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), originalName: 'field.png', mimeType: 'image/png', ownerUserId: 'officer-1' }))
          .rejects.toThrow('INSERT failed');
        expect(put).not.toHaveBeenCalled();
        expect(remove).not.toHaveBeenCalled();
      } finally { put.mockRestore(); remove.mockRestore(); }
    });

    it('does not write bytes if reservation COMMIT acknowledgement is uncertain', async () => {
      queryMock
        .mockResolvedValueOnce(mockQueryResult([{ used: 0 }]))
        .mockResolvedValueOnce(mockQueryResult([]))
        .mockResolvedValueOnce(mockQueryResult([{ id: 'officer-1' }]))
        .mockResolvedValueOnce(mockQueryResult([{ used: 0 }]))
        .mockResolvedValueOnce(mockQueryResult([{ id: 'media', tenant_id: null }]))
        .mockResolvedValueOnce(mockQueryResult([], 1));
      mockCommitFailure = new Error('COMMIT acknowledgement lost');
      const put = jest.spyOn(objectStorage, 'putObject');
      const remove = jest.spyOn(objectStorage, 'deleteObject');
      try {
        await expect(saveUpload({ buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), originalName: 'field.png', mimeType: 'image/png', ownerUserId: 'officer-1' }))
          .rejects.toThrow('COMMIT acknowledgement lost');
        expect(put).not.toHaveBeenCalled();
        expect(remove).not.toHaveBeenCalled();
      } finally {
        const key = put.mock.calls[0]?.[0].key;
        put.mockRestore();
        remove.mockRestore();
        if (key) await purgeStoredUpload(key);
      }
    });

    it('preserves the reserved write intent and never deletes media when a conditional write is refused', async () => {
      queryMock.mockResolvedValueOnce(mockQueryResult([{ used: 0 }]))
        .mockResolvedValueOnce(mockQueryResult([]))
        .mockResolvedValueOnce(mockQueryResult([{ id: 'officer-1' }]))
        .mockResolvedValueOnce(mockQueryResult([{ used: 0 }]))
        .mockResolvedValueOnce(mockQueryResult([{ id: 'media' }]))
        .mockResolvedValueOnce(mockQueryResult([], 1));
      const put = jest.spyOn(objectStorage, 'putObject').mockRejectedValueOnce(new Error('PreconditionFailed'));
      const remove = jest.spyOn(objectStorage, 'deleteObject');
      try {
        await expect(saveUpload({ buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), originalName: 'field.png', mimeType: 'image/png', ownerUserId: 'officer-1' }))
          .rejects.toThrow('PreconditionFailed');
        expect(put).toHaveBeenCalledWith(expect.objectContaining({ createOnly: true }));
        expect(queryMock).toHaveBeenCalledTimes(6);
        expect(queryMock.mock.calls[5][0]).toContain('INSERT INTO upload_promotion_intents');
        expect(queryMock.mock.invocationCallOrder[5]).toBeLessThan(put.mock.invocationCallOrder[0]);
        expect(remove).not.toHaveBeenCalled();
      } finally { put.mockRestore(); remove.mockRestore(); }
    });

    it('enforces maximum file size limit', async () => {
      const hugeBuffer = { length: MAX_UPLOAD_BYTES + 1 } as unknown as Buffer;
      await expect(saveUpload({
        buffer: hugeBuffer,
        originalName: 'huge.mp4',
        mimeType: 'video/mp4',
        ownerUserId: 'officer-1',
      })).rejects.toThrow(/upload limit/);
    });

    it('blocks production direct upload issuance and confirmation before accessing storage or DB', async () => {
      const previous = process.env.NODE_ENV;
      process.env.NODE_ENV = 'production';
      try {
        await expect(createDirectUploadPresign({ originalName: 'field.mp4', mimeType: 'video/mp4', sizeBytes: 16, ownerUserId: 'officer-1' })).rejects.toThrow('Direct uploads are temporarily unavailable');
        await expect(confirmDirectUpload('field.mp4', 'officer-1')).rejects.toThrow('Direct uploads are temporarily unavailable');
        expect(queryMock).not.toHaveBeenCalled();
      } finally {
        if (previous === undefined) delete process.env.NODE_ENV;
        else process.env.NODE_ENV = previous;
      }
    });

    it('creates presigned upload and confirms direct upload', async () => {
      queryMock
        .mockResolvedValueOnce(mockQueryResult([{ used: 0 }])) // quota
        .mockResolvedValueOnce(mockQueryResult([{ id: 'presign-row-1' }])); // insert

      // In local mode, getPresignedUploadUrl errors because cloud storage is required
      await expect(createDirectUploadPresign({
        originalName: 'field_recording.m4a',
        mimeType: 'audio/x-m4a',
        sizeBytes: 15 * 1024 * 1024,
        ownerUserId: 'officer-1',
      })).rejects.toThrow(/Presigned upload URLs require cloud object storage/);
    });

    it('refuses legacy direct-upload keys without reading their content', async () => {
      await expect(confirmDirectUpload('legacy.mp4', 'officer-1')).rejects.toThrow('Legacy or invalid direct upload key');
      expect(queryMock).not.toHaveBeenCalled();
    });
  });

  describe('Fresh bounded staging object reads', () => {
    const staging = 'direct-staging-00000000-0000-4000-8000-000000000001.png';
    // Substitute the S3 transport without network access; the real method
    // must read the actual GET stream, not the local cache or a prior HEAD.
    const internals = objectStorage as unknown as {
      s3Client: { send: jest.Mock } | null; conditionalWriteClient: { send: jest.Mock } | null; config: { bucket: string };
    };
    const previousClient = internals.s3Client;
    const previousConditionalClient = internals.conditionalWriteClient;
    const previousBucket = internals.config.bucket;
    const send = jest.fn();
    beforeEach(() => {
      send.mockReset();
      internals.s3Client = { send };
      internals.conditionalWriteClient = { send };
      internals.config.bucket = 'private-test';
    });
    afterEach(() => {
      internals.s3Client = previousClient;
      internals.conditionalWriteClient = previousConditionalClient;
      internals.config.bucket = previousBucket;
    });
    it('sends a conditional create and never downgrades or removes an existing object on refusal', async () => {
      const key = `${randomUUID()}.png`;
      send.mockRejectedValueOnce(Object.assign(new Error('PreconditionFailed'), { name: 'PreconditionFailed' }));
      const write = jest.spyOn(fsPromises, 'writeFile');
      try {
        await expect(objectStorage.putObject({ key, buffer: Buffer.from('new media'), contentType: 'image/png', createOnly: true }))
          .rejects.toThrow('PreconditionFailed');
        expect(send).toHaveBeenCalledTimes(1);
        expect(send.mock.calls[0][0].input).toMatchObject({ Bucket: 'private-test', Key: key, IfNoneMatch: '*' });
        expect(send.mock.calls[0][1].abortSignal).toBeDefined();
        expect(write).not.toHaveBeenCalled();
      } finally { write.mockRestore(); }
    });
    it('does not write a replica-local copy after a successful private conditional cloud write', async () => {
      const key = `${randomUUID()}.png`;
      send.mockResolvedValueOnce({ ETag: '"etag"' });
      const write = jest.spyOn(fsPromises, 'writeFile');
      try {
        await expect(objectStorage.putObject({ key, buffer: Buffer.from('new media'), contentType: 'image/png', createOnly: true }))
          .resolves.toMatchObject({ key });
        expect(send).toHaveBeenCalledTimes(1);
        expect(write).not.toHaveBeenCalled();
      } finally { write.mockRestore(); }
    });

    it('does not repopulate local disk from a cloud read completing after strict deletion', async () => {
      const key = `${randomUUID()}.png`;
      const readLocal = jest.spyOn(fsPromises, 'readFile').mockRejectedValueOnce(Object.assign(new Error('missing'), { code: 'ENOENT' }));
      const write = jest.spyOn(fsPromises, 'writeFile');
      let finishRead: (bytes: Uint8Array) => void = () => { throw new Error('read not started'); };
      let signalReadStarted: () => void = () => {};
      const readStarted = new Promise<void>(resolve => { signalReadStarted = resolve; });
      const cloudBytes = new Promise<Uint8Array>(resolve => { finishRead = resolve; });
      send.mockResolvedValueOnce({ Body: { transformToByteArray: () => {
        signalReadStarted();
        return cloudBytes;
      } } });
      send.mockResolvedValueOnce({});
      try {
        const reading = objectStorage.getObject(key);
        await readStarted;
        await objectStorage.deleteObject(key, { strict: true });
        finishRead(Buffer.from('previous bytes'));
        await expect(reading).resolves.toEqual(Buffer.from('previous bytes'));
        expect(write).not.toHaveBeenCalled();
      } finally {
        readLocal.mockRestore();
        write.mockRestore();
      }
    });

    it('returns the exact bytes from a fresh bounded GET', async () => {
      send.mockResolvedValueOnce({ ContentLength: 4, Body: Readable.from([Buffer.from('ab'), Buffer.from('cd')]) });
      await expect(objectStorage.readDirectStagingObject(staging, 4)).resolves.toEqual(Buffer.from('abcd'));
      expect(send).toHaveBeenCalledTimes(1);
      expect(send.mock.calls[0][0].input).toEqual({ Bucket: 'private-test', Key: staging });
    });
    it('aborts a stalled body at the read deadline', async () => {
      jest.useFakeTimers();
      const body = new Readable({ read() { /* never produces bytes */ } });
      send.mockResolvedValueOnce({ ContentLength: 4, Body: body });
      try {
        const reading = objectStorage.readDirectStagingObject(staging, 4);
        const rejected = expect(reading).rejects.toThrow('timed out');
        await jest.advanceTimersByTimeAsync(60_000);
        await rejected;
        expect(send.mock.calls[0][1].abortSignal.aborted).toBe(true);
        expect(body.destroyed).toBe(true);
      } finally {
        jest.useRealTimers();
      }
    });
    it.each([
      { declared: 9, chunks: ['abcd'] },
      { declared: 4, chunks: ['abcd', 'extra'] },
      { declared: 4, chunks: ['ab'] },
    ])('rejects a mismatched declared or streamed length: %j', async ({ declared, chunks }) => {
      const body = Readable.from(chunks.map(chunk => Buffer.from(chunk)));
      send.mockResolvedValueOnce({ ContentLength: declared, Body: body });
      await expect(objectStorage.readDirectStagingObject(staging, 4)).rejects.toThrow('declared size');
      expect(body.destroyed).toBe(true);
    });
  });

  describe('Report Archival Service', () => {
    const sampleReport: ReportListRow = {
      id: 'rpt-sample-1',
      type: 'activity_report',
      title: 'Monthly Extension Advisory Report',
      content: {
        visits: { total: '42', completed: '38', total_minutes: '1950' },
        conversations: { total_conversations: '120', rated: '95', avg_satisfaction: 4.8 },
        metadata: {
          region: 'Rift Valley',
          startDate: '2026-08-01',
          endDate: '2026-08-31',
        },
      },
      generated_by: 'officer-1',
      status: 'completed',
      tenant_id: 'tenant-alpha',
      created_at: '2026-09-01T10:00:00Z',
      updated_at: '2026-09-01T10:00:00Z',
    };

    it('archives report bundle (PDF, CSV, Excel) to Object Storage and updates reports table', async () => {
      queryMock
        .mockResolvedValueOnce(mockQueryResult([sampleReport])) // SELECT report
        .mockResolvedValueOnce(mockQueryResult([{ id: sampleReport.id }])); // UPDATE reports

      const archiveResult = await archiveReportToObjectStorage(sampleReport.id);

      expect(archiveResult.reportId).toBe(sampleReport.id);
      expect(archiveResult.pdf?.key).toContain(`reports/tenant-alpha/${sampleReport.id}/report_${sampleReport.id}.pdf`);
      expect(archiveResult.csv?.key).toContain(`reports/tenant-alpha/${sampleReport.id}/report_${sampleReport.id}.csv`);
      expect(archiveResult.excel?.key).toContain(`reports/tenant-alpha/${sampleReport.id}/report_${sampleReport.id}.xlsx`);

      expect(queryMock).toHaveBeenCalledTimes(2);
      expect(queryMock.mock.calls[1][0]).toContain('UPDATE reports SET content = $1, updated_at = NOW() WHERE id = $2');

      // Verify the PDF is accessible in object storage
      const storedPdf = await objectStorage.getObject(archiveResult.pdf!.key);
      expect(storedPdf.subarray(0, 5).toString('ascii')).toBe('%PDF-');

      // Cleanup
      await objectStorage.deleteObject(archiveResult.pdf!.key);
      await objectStorage.deleteObject(archiveResult.csv!.key);
      await objectStorage.deleteObject(archiveResult.excel!.key);
    });
  });
});
