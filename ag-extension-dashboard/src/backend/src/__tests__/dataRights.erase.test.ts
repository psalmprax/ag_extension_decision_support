import express from 'express';
import request from 'supertest';
import dataRightsRouter from '@/routes/dataRights';
import { query, withTransaction } from '@/services/databaseService';
import { appendChainedAuditEntry } from '@/services/audit/auditChain';
import { auditDataAction, getFarmerForPrincipal } from '@/services/dataGovernanceService';
import { purgeStoredUpload } from '@/services/uploadService';

jest.mock('@/middleware/authorize', () => ({
  authorize: () => (req: express.Request, _res: express.Response, next: express.NextFunction) => {
    req.user = { userId: 'officer-1', role: 'extension_officer', email: 'officer@example.test', isDemo: false, tenantId: 'tenant-1' };
    next();
  },
}));
jest.mock('@/services/databaseService', () => ({ query: jest.fn(), withTransaction: jest.fn() }));
jest.mock('@/services/audit/auditChain', () => ({ appendChainedAuditEntry: jest.fn(async () => undefined) }));
jest.mock('@/services/dataGovernanceService', () => ({
  auditDataAction: jest.fn(async () => undefined),
  getFarmerForPrincipal: jest.fn(),
  principalFromRequest: (user: unknown) => user ?? null,
}));
jest.mock('@/services/uploadService', () => ({ purgeStoredUpload: jest.fn(async () => undefined) }));
jest.mock('@/utils/logger', () => ({ logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() } }));

const mockQuery = jest.mocked(query);
const mockTransactionQuery = jest.fn();
const mockWithTransaction = jest.mocked(withTransaction);
const app = express();
app.use(express.json());
app.use('/data-rights', dataRightsRouter);

/** Answers each statement of the erasure by what it touches. */
function databaseWith(farmerFound: boolean, caseIds = ['case-1']) {
  let pending = true;
  mockQuery.mockImplementation((async (sql: string) => {
    if (sql.includes('UPDATE chat_messages')) return { rows: [], rowCount: 3 };
    if (sql.includes('SELECT id, storage_key, direct_staging_key')) return { rows: pending ? [{ id: 'upload-1', storage_key: 'photo-1.png', direct_staging_key: null }] : [], rowCount: pending ? 1 : 0 };
    if (sql.includes("SET status = 'deleted'")) { pending = false; return { rows: [], rowCount: 1 }; }
    if (sql.includes('SET purge_attempted_at')) return { rows: [], rowCount: 1 };
    if (sql.includes('COUNT(*) AS pending')) return { rows: [{ pending: pending ? '1' : '0' }], rowCount: 1 };
    return { rows: [], rowCount: 0 };
  }) as unknown as typeof query);
  mockTransactionQuery.mockImplementation(async (sql: string) => {
    if (sql.includes('SELECT id, is_active FROM farmers')) {
      return { rows: farmerFound ? [{ id: 'farmer-1', is_active: true }] : [], rowCount: farmerFound ? 1 : 0 };
    }
    if (sql.includes("to_regclass('public.decision_cases')")) return { rows: [{ available: true }], rowCount: 1 };
    if (sql.includes('SELECT id FROM decision_cases')) {
      return { rows: caseIds.map(id => ({ id })), rowCount: caseIds.length };
    }
    if (sql.includes('UPDATE farmers')) {
      return { rows: farmerFound ? [{ id: 'farmer-1', is_active: false }] : [], rowCount: farmerFound ? 1 : 0 };
    }
    return { rows: [], rowCount: 0 };
  });
}

const statement = (fragment: string) => mockQuery.mock.calls.find(([sql]) => String(sql).includes(fragment));
const transactionStatement = (fragment: string) => mockTransactionQuery.mock.calls.find(([sql]) => String(sql).includes(fragment));

describe('DELETE /data-rights/farmers/:farmerId', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockWithTransaction.mockImplementation((async callback =>
      callback({ query: mockTransactionQuery } as never)) as typeof withTransaction);
    jest.mocked(getFarmerForPrincipal).mockResolvedValue({ id: 'farmer-1', is_active: true } as Awaited<ReturnType<typeof getFarmerForPrincipal>>);
  });

  it('erases the farmer record, visit notes, photos and the farmer\'s conversations', async () => {
    databaseWith(true);
    const res = await request(app).delete('/data-rights/farmers/farmer-1').send({ confirm: true });

    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ farmerId: 'farmer-1', status: 'deleted' });
    expect(String(transactionStatement('UPDATE farmers')?.[0])).toContain("first_name = 'Deleted'");
    expect(statement('UPDATE visits SET notes = NULL')).toBeTruthy();
    expect(purgeStoredUpload).toHaveBeenCalledWith('photo-1.png');
    expect(transactionStatement("SET status = 'deletion_pending'")).toBeTruthy();
    expect(statement('purge_confirmed_at = NOW()')).toBeTruthy();

    const [sql, params] = statement('UPDATE chat_messages') ?? [];
    expect(String(sql)).toContain('SELECT id FROM chat_conversations WHERE farmer_id = $1');
    expect(String(sql)).toContain("content = '[deleted]'");
    expect((params as unknown[])[0]).toBe('farmer-1');
    expect(JSON.parse((params as string[])[1])).toMatchObject({ deletedBy: 'officer-1', erasure: true });
    expect(auditDataAction).toHaveBeenCalledWith(expect.anything(), 'farmer_data_deleted', expect.objectContaining({ erasedMessages: 3, purgedUploads: 1 }));
    expect(transactionStatement('DELETE FROM decision_cases')).toBeTruthy();
    expect(transactionStatement('UPDATE recommendation_reviews')).toBeTruthy();
    expect(String(transactionStatement('UPDATE recommendation_reviews')?.[0])).toContain("recommendation = '[deleted]'");
    expect(String(transactionStatement('UPDATE recommendation_reviews')?.[0])).toContain('WHERE farmer_id = $1');
    expect(appendChainedAuditEntry).toHaveBeenCalledWith(
      expect.arrayContaining(['farmer_decision_cases_erased', 'decision_case_erasure', 'farmer-1', 200, null]),
      expect.anything(),
    );
  });

  it('returns pending when storage deletion fails, and does not release the quota', async () => {
    databaseWith(true);
    jest.mocked(purgeStoredUpload).mockRejectedValueOnce(new Error('storage unavailable'));
    const res = await request(app).delete('/data-rights/farmers/farmer-1').send({ confirm: true });
    expect(res.status).toBe(202);
    expect(res.body.data).toEqual({ farmerId: 'farmer-1', status: 'deletion_pending', pendingUploads: 1 });
    expect(transactionStatement("SET status = 'deletion_pending'")).toBeTruthy();
    expect(statement('purge_confirmed_at = NOW()')).toBeUndefined();
    expect(auditDataAction).toHaveBeenCalledWith(expect.anything(), 'farmer_data_deletion_pending', expect.objectContaining({ pendingUploads: 1, purgedUploads: 0 }));
  });

  it('erases case narratives and writes a content-free transactional audit anchor', async () => {
    databaseWith(true, ['case-1', 'case-2']);
    const res = await request(app).delete('/data-rights/farmers/farmer-1').send({ confirm: true });

    expect(res.status).toBe(200);
    expect(transactionStatement('DELETE FROM decision_cases')).toBeTruthy();
    expect(appendChainedAuditEntry).toHaveBeenCalledTimes(1);
    const [values] = jest.mocked(appendChainedAuditEntry).mock.calls[0] ?? [];
    expect(values?.[10]).toBeNull();
  });

  it('needs an explicit confirmation, and erases nothing without it', async () => {
    databaseWith(true);
    const res = await request(app).delete('/data-rights/farmers/farmer-1').send({});
    expect(res.status).toBe(400);
    expect(mockQuery).not.toHaveBeenCalled();
  });

  it('refuses a farmer the person may not see', async () => {
    jest.mocked(getFarmerForPrincipal).mockResolvedValue(null);
    databaseWith(true);
    const res = await request(app).delete('/data-rights/farmers/farmer-2').send({ confirm: true });
    expect(res.status).toBe(403);
    expect(mockQuery).not.toHaveBeenCalled();
  });

  it('touches no conversation when the farmer is not found', async () => {
    databaseWith(false);
    const res = await request(app).delete('/data-rights/farmers/farmer-1').send({ confirm: true });
    expect(res.status).toBe(404);
    expect(statement('UPDATE chat_messages')).toBeUndefined();
  });
});
