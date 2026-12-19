jest.mock('@/services/databaseService', () => ({ query: jest.fn() }));
jest.mock('@/services/aiProvider/aiProvider', () => ({ AIRouter: { routeRequest: jest.fn() } }));
jest.mock('@/utils/logger', () => ({
    logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

import { AIRouter } from '@/services/aiProvider/aiProvider';
import { query } from '@/services/databaseService';
import { EMBEDDING_DIMENSIONS } from '@/services/embeddingCache';
import { retryEmbeddingTimeouts, VectorService } from '@/services/vectorService';

/**
 * Live checks' retrieval evaluation lost its first seed article: the provider took longer than
 * the 3.5 s budget, and both retries failed at once, joined to the call that had timed out.
 * The retry helper and the embedding cache each passed their own tests; this runs them together.
 */
describe('seeding an article while the embedding provider is slow', () => {
    afterEach(() => { jest.useRealTimers(); });

    it('stores the embedding from the one provider call when it answers after the first attempt timed out', async () => {
        jest.useFakeTimers();
        const vector = new Array<number>(EMBEDDING_DIMENSIONS).fill(0.1);
        const route = jest.mocked(AIRouter.routeRequest)
            .mockImplementation(() => new Promise(resolve => { setTimeout(() => resolve({ embedding: vector }), 5000); }));
        jest.mocked(query).mockResolvedValue({ rows: [], rowCount: 1 });

        const seeded = retryEmbeddingTimeouts('Maize Disease Management', () => VectorService.upsertDocument(
            'seed-maize-disease', 'Scout maize weekly for leaf blight and rust.', { title: 'Maize Disease Management' },
        ));
        await jest.advanceTimersByTimeAsync(5000);

        await expect(seeded).resolves.toBeUndefined();
        expect(route).toHaveBeenCalledTimes(1);
        expect(query).toHaveBeenCalledTimes(1);
        expect(jest.mocked(query).mock.calls[0][1]).toContainEqual(vector);
    });
});
