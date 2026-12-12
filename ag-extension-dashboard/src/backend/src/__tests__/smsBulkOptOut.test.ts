/**
 * A bulk text is a notice, and a farmer who sends STOP is told they will get no more notices
 * (their officer can still answer their messages). So bulk texts leave opted-out farmers out and
 * say so, while a one-to-one text from the officer still goes.
 */
const mockQuery = jest.fn();
const mockSendBulk = jest.fn();
const mockSend = jest.fn();
jest.mock('../services/databaseService', () => ({ query: (...args: unknown[]) => mockQuery(...args), getPool: jest.fn() }));
jest.mock('../services/smsService', () => ({ smsService: { sendBulkSMS: (...args: unknown[]) => mockSendBulk(...args), sendSMS: (...args: unknown[]) => mockSend(...args) } }));
jest.mock('../services/usageService', () => ({ usageService: { incrementUsage: jest.fn(), incrementUsageBy: jest.fn() } }));
jest.mock('../middleware/usageMiddleware', () => ({ checkUsageLimit: () => (_req: unknown, _res: unknown, next: () => void) => next() }));
jest.mock('../middleware/validate', () => ({ validate: () => (_req: unknown, _res: unknown, next: () => void) => next() }));
jest.mock('../middleware/authorize', () => ({ authorize: () => (_req: unknown, _res: unknown, next: () => void) => next() }));
jest.mock('../services/messageAccessService', () => ({
  checkMessageAccess: jest.fn().mockResolvedValue({ farmerId: null }),
  MessageAccessError: class extends Error { statusCode = 403; },
}));
jest.mock('../services/aiProvider/aiProvider', () => ({ AIProviderFactory: { getProvider: jest.fn() } }));
jest.mock('../utils/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));

import express from 'express';
import request from 'supertest';
import smsRouter from '../routes/sms';

const STOPPED = '+254700000101';
const LISTENING = '+254700000102';

function app() {
  const server = express();
  server.use(express.json());
  server.use((req, _res, next) => { (req as unknown as { user: object }).user = { userId: 'off-1', role: 'extension_officer' }; next(); });
  server.use('/sms', smsRouter);
  return server;
}

beforeEach(() => {
  mockQuery.mockReset().mockImplementation(async (sql: string, params?: unknown[]) => {
    if (sql.includes('sms_opt_out = true')) {
      // The lookup matches on digits; this farmer's number is stored as STOPPED.
      const digits = (params?.[0] as string[]) ?? [];
      const stored = STOPPED.replace(/\D/g, '');
      return { rows: digits.includes(stored) ? [{ digits: stored }] : [] };
    }
    return { rows: [] };
  });
  mockSendBulk.mockReset().mockImplementation(async ({ recipients }: { recipients: string[] }) => ({ sent: recipients.length, failed: 0, suppressed: 0, results: [] }));
  mockSend.mockReset().mockResolvedValue(true);
});

describe('bulk texts and STOP', () => {
  it('leave out a farmer who sent STOP, and report them', async () => {
    const res = await request(app()).post('/sms/bulk').send({ recipients: [STOPPED, LISTENING], message: 'Rain expected tomorrow.' });
    expect(res.status).toBe(200);
    expect(mockSendBulk).toHaveBeenCalledTimes(1);
    expect(mockSendBulk.mock.calls[0][0].recipients).toEqual([LISTENING]);
    expect(res.body).toMatchObject({ sent: 1, suppressed: 1, optedOut: [STOPPED] });
  });

  it('send nothing when every recipient sent STOP', async () => {
    const res = await request(app()).post('/sms/bulk').send({ recipients: [STOPPED], message: 'Rain expected tomorrow.' });
    expect(res.status).toBe(200);
    expect(mockSendBulk).not.toHaveBeenCalled();
    expect(res.body).toMatchObject({ sent: 0, suppressed: 1, optedOut: [STOPPED] });
  });

  it("still let an officer's one-to-one text reach that farmer", async () => {
    const res = await request(app()).post('/sms/send').send({ to: STOPPED, message: 'Your seed is at the depot.' });
    expect(res.status).toBe(200);
    expect(mockSend).toHaveBeenCalledTimes(1);
  });
});
