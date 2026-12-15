import { query } from '@/services/databaseService';
import { logger } from '@/utils/logger';
import { pruneExpiredSharedAnswers, startSharedAnswerRetention, stopSharedAnswerRetention } from '@/workers/sharedAnswerRetentionWorker';

jest.mock('@/services/databaseService', () => ({ query: jest.fn() }));
jest.mock('@/utils/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn() } }));
const mocked = jest.mocked(query);

describe('independent shared answer retention', () => {
    beforeEach(() => { jest.useFakeTimers(); jest.resetAllMocks(); });
    afterEach(async () => { await stopSharedAnswerRetention(); jest.useRealTimers(); });

    it('bounds the SQL batch, takes a transaction lock and avoids locked rows', async () => {
        mocked.mockResolvedValue({ rows: [{ removed: 2, oldest_remaining_age_seconds: null }], rowCount: 1 });
        await expect(pruneExpiredSharedAnswers()).resolves.toBe(2);
        expect(mocked).toHaveBeenCalledWith(expect.stringContaining('pg_try_advisory_xact_lock'), [200, 60], { statementTimeoutMs: 2000, acquireTimeoutMs: 350 });
        expect(mocked.mock.calls[0]![0]).toContain('FOR UPDATE OF cache SKIP LOCKED');
        expect(mocked.mock.calls[0]![0]).toContain('state.next_run_at <= statement_timestamp()');
        expect(mocked.mock.calls[0]![0]).toContain('CROSS JOIN admitted');
    });

    it('reports the oldest remaining expired record without logging its contents', async () => {
        mocked.mockResolvedValue({ rows: [{ removed: 200, oldest_remaining_age_seconds: 900 }], rowCount: 1 });
        await expect(pruneExpiredSharedAnswers()).resolves.toBe(200);
        expect(logger.warn).toHaveBeenCalledWith('Shared answer cache expiry backlog remains', { oldestAgeSeconds: 900, removed: 200, batchLimit: 200 });
        expect(mocked.mock.calls[0]![0]).toContain('NOT EXISTS (SELECT 1 FROM deleted WHERE deleted.scope_key = cache.scope_key)');
    });

    it('starts immediately, then runs without any advisory traffic and stops cleanly', async () => {
        mocked.mockResolvedValue({ rows: [], rowCount: 0 });
        startSharedAnswerRetention();
        startSharedAnswerRetention();
        await jest.advanceTimersByTimeAsync(0);
        expect(mocked).toHaveBeenCalledTimes(1);
        await jest.advanceTimersByTimeAsync(60_000);
        expect(mocked).toHaveBeenCalledTimes(2);
        await stopSharedAnswerRetention();
        await jest.advanceTimersByTimeAsync(120_000);
        expect(mocked).toHaveBeenCalledTimes(2);
    });

    it('does not overlap a stalled database call and recovers after failure', async () => {
        let reject!: (error: Error) => void;
        mocked.mockImplementationOnce(() => new Promise((_resolve, fail) => { reject = fail; }));
        mocked.mockResolvedValue({ rows: [], rowCount: 0 });
        startSharedAnswerRetention();
        try {
            await jest.advanceTimersByTimeAsync(120_000);
            expect(mocked).toHaveBeenCalledTimes(1);
        } finally { reject(new Error('database unavailable')); }
        await jest.advanceTimersByTimeAsync(0);
        expect(logger.warn).toHaveBeenCalledWith('Shared answer cache expiry batch failed');
        await jest.advanceTimersByTimeAsync(60_000);
        expect(mocked).toHaveBeenCalledTimes(2);
    });
});
