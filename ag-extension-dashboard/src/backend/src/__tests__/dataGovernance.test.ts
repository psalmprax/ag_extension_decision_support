import fs from 'fs/promises';
import os from 'os';
import path from 'path';

const queryMock = jest.fn();
jest.mock('@/services/databaseService', () => ({
  query: queryMock,
  withTransaction: (run: (client: { query: typeof queryMock }) => Promise<unknown>) => run({ query: queryMock }),
}));

import { getFarmerForPrincipal } from '@/services/dataGovernanceService';
import { saveUpload } from '@/services/uploadService';

describe('data governance contracts', () => {
  const uploadDir = path.join(os.tmpdir(), `ag-extension-governance-${process.pid}`);

  beforeEach(() => {
    queryMock.mockReset();
    process.env.UPLOAD_DIR = uploadDir;
  });

  afterAll(async () => {
    await fs.rm(uploadDir, { recursive: true, force: true });
    delete process.env.UPLOAD_DIR;
  });

  it('fails closed when a farmer and principal belong to different tenants', async () => {
    queryMock
      .mockResolvedValueOnce({
        rows: [{ id: 'farmer-1', user_id: 'owner-1', assigned_officer_id: 'officer-1', region: 'Central', tenant_id: 'tenant-a', is_active: true }],
      })
      .mockResolvedValueOnce({ rows: [{ tenant_id: 'tenant-b' }] });

    await expect(getFarmerForPrincipal('farmer-1', { userId: 'officer-1', role: 'extension_officer' }))
      .resolves.toBeNull();
  });

  it('allows an assigned officer in the same tenant', async () => {
    queryMock
      .mockResolvedValueOnce({
        rows: [{ id: 'farmer-1', user_id: 'owner-1', assigned_officer_id: 'officer-1', region: 'Central', tenant_id: 'tenant-a', is_active: true }],
      })
      .mockResolvedValueOnce({ rows: [{ tenant_id: 'tenant-a' }] });

    await expect(getFarmerForPrincipal('farmer-1', { userId: 'officer-1', role: 'extension_officer' }))
      .resolves.toMatchObject({ id: 'farmer-1' });
  });

  it('rejects an upload that would exceed the per-user storage quota before scanning or writing', async () => {
    queryMock.mockResolvedValueOnce({ rows: [{ used: String(500 * 1024 * 1024) }] });
    await expect(saveUpload({
      buffer: Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('image')]),
      originalName: 'photo.png',
      mimeType: 'image/png',
      ownerUserId: 'officer-1',
    })).rejects.toThrow(/Storage quota exceeded/);
    expect(queryMock).toHaveBeenCalledTimes(1); // no INSERT after the quota rejection
  });

  it('rejects a PNG whose bytes do not match the declared MIME type', async () => {
    await expect(saveUpload({
      buffer: Buffer.from('not a png'),
      originalName: 'photo.png',
      mimeType: 'image/png',
      ownerUserId: 'officer-1',
    })).rejects.toThrow('does not match the declared type');
    expect(queryMock).not.toHaveBeenCalled();
  });

  it('stores a content-validated upload with an opaque key', async () => {
    // Early quota, isolation, owner lock, authoritative quota, reservation and intent, then activation.
    queryMock
      .mockResolvedValueOnce({ rows: [{ used: 0 }] })
      .mockResolvedValueOnce({ rows: [], rowCount: 0 })
      .mockResolvedValueOnce({ rows: [{ id: 'officer-1' }], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [{ used: 0 }] })
      .mockResolvedValueOnce({ rows: [{ id: 'upload-1', tenant_id: 'tenant-a' }], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 1 }) // durable intent
      .mockResolvedValueOnce({ rows: [], rowCount: 1 }) // acknowledged write
      .mockResolvedValueOnce({ rows: [], rowCount: 1 }) // activation
      .mockResolvedValueOnce({ rows: [], rowCount: 1 }); // atomic intent retirement
    const result = await saveUpload({
      buffer: Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('image')]),
      originalName: '../../field photo.png',
      mimeType: 'image/png',
      ownerUserId: 'officer-1',
    });

    expect(queryMock.mock.calls[4][0]).toContain("'server_pending'");
    expect(queryMock.mock.calls[5][0]).toContain('INSERT INTO upload_promotion_intents');
    expect(queryMock.mock.calls[6][0]).toContain("state='written'");
    expect(queryMock.mock.calls[7][0]).toContain("status='active'");
    expect(queryMock.mock.calls[8][0]).toContain('DELETE FROM upload_promotion_intents');
    expect(result.id).toBe('upload-1');
    expect(result.storageKey).toMatch(/^[a-f0-9-]+\.png$/);
    expect(result.originalName).toBe('field_photo.png');
    expect(result.url).toContain('/api/v1/upload/file/');
  });
});

describe('demo farmers in the access check', () => {
  const demoFarmer = { id: 'farmer-demo', user_id: null, assigned_officer_id: 'demo-officer', region: 'Central', tenant_id: 'tenant-a', is_active: true, is_demo: true };

  beforeEach(() => queryMock.mockReset());

  it('hides a demo farmer from a real admin', async () => {
    queryMock.mockResolvedValueOnce({ rows: [demoFarmer] });
    await expect(getFarmerForPrincipal('farmer-demo', { userId: 'admin-1', role: 'admin' })).resolves.toBeNull();
  });

  it('hides a real farmer from the demo session', async () => {
    queryMock.mockResolvedValueOnce({ rows: [{ ...demoFarmer, is_demo: false }] });
    await expect(getFarmerForPrincipal('farmer-demo', { userId: 'demo-officer', role: 'extension_officer', isDemo: true }))
      .resolves.toBeNull();
  });

  it('lets the demo session reach its own demo farmer', async () => {
    queryMock
      .mockResolvedValueOnce({ rows: [demoFarmer] })
      .mockResolvedValueOnce({ rows: [{ tenant_id: 'tenant-a' }] });
    await expect(getFarmerForPrincipal('farmer-demo', { userId: 'demo-officer', role: 'extension_officer', isDemo: true }))
      .resolves.toMatchObject({ id: 'farmer-demo' });
  });
});
