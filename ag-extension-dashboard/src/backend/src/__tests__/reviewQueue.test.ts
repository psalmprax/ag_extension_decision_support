import { enqueueAdvisoryReview, enqueueKnowledgeReview, reviewTriggerFor } from '../services/knowledge/reviewQueue';
import { query } from '../services/databaseService';

jest.mock('../services/databaseService', () => ({ query: jest.fn() }));
jest.mock('../utils/logger', () => ({
    logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

const mockQuery = query as jest.Mock;

describe('reviewTriggerFor', () => {
    const grounded = { status: 'retrieved_not_independently_verified', invalidReferences: false };

    it('queues safety-flagged advice first, whatever its sources', () => {
        expect(reviewTriggerFor(grounded, false)).toBe('safety_boundary');
    });

    it('queues answers that cite sources they were not given', () => {
        expect(reviewTriggerFor({ ...grounded, invalidReferences: true }, true)).toBe('invalid_references');
    });

    it('queues answers with no retrieved sources', () => {
        expect(reviewTriggerFor({ status: 'general_guidance_only', invalidReferences: false }, true)).toBe('no_sources');
    });

    it('does not queue cleanly sourced answers', () => {
        expect(reviewTriggerFor(grounded, true)).toBeNull();
    });
});

describe('enqueueAdvisoryReview', () => {
    beforeEach(() => mockQuery.mockReset());

    it('inserts against the conversation\'s farmer and tenant with the trigger', async () => {
        mockQuery.mockResolvedValueOnce({ rows: [{ id: 'r1' }] });
        const id = await enqueueAdvisoryReview({ conversationId: 'c1', createdBy: 'u1', recommendation: 'advice', trigger: 'no_sources' });
        expect(id).toBe('r1');
        const [sql, params, options] = mockQuery.mock.calls[0];
        expect(sql).toContain('JOIN farmers f ON f.id = cv.farmer_id');
        expect(params).toEqual(['c1', 'u1', 'advice', 'no_sources']);
        expect(options).toEqual({ statementTimeoutMs: 1500 });
        expect(sql).toContain('FOR SHARE OF f');
        expect(sql).toContain('f.is_active IS TRUE');
    });

    describe('enqueueKnowledgeReview', () => {
        beforeEach(() => mockQuery.mockReset());

        it('only queues answers for users with an active, linked farmer profile', async () => {
            mockQuery.mockResolvedValueOnce({ rows: [], rowCount: 0 });
            await expect(enqueueKnowledgeReview({
                userId: 'u1', expectedTenantId: 'tenant', history: { answer: 'Safe guidance' }, question: 'Private question', recommendation: 'Answer', trigger: 'no_sources',
            })).resolves.toBeNull();
            expect(mockQuery.mock.calls[0]?.[0]).toContain('JOIN LATERAL');
            expect(mockQuery.mock.calls[0]?.[0]).not.toContain('LEFT JOIN LATERAL');
            const sql = mockQuery.mock.calls[0][0];
            expect(sql).toContain('u.tenant_id=profile.tenant_id');
            expect(sql).toContain('profile.is_active IS TRUE');
            expect(sql).toContain('profile.is_demo IS NOT TRUE');
            expect(sql).toContain('u.is_active IS TRUE');
            expect(sql).toContain('u.is_demo IS NOT TRUE');
            expect(sql).toContain("u.role = 'farmer'");
            expect(sql).toContain('f.tenant_id = $6');
            expect(mockQuery.mock.calls[0][1][5]).toBe('tenant');
            expect(sql).toContain('FOR SHARE OF u');
            expect(sql).toContain('INSERT INTO knowledge_searches');
            expect(sql).not.toContain('COALESCE(f.tenant_id');
        });
        it('fails closed without a resolved retrieval tenant', async () => {
            await expect(enqueueKnowledgeReview({ userId: 'u1', expectedTenantId: null, history: { answer: 'Safe guidance' }, question: 'q', recommendation: 'candidate', trigger: 'no_sources' })).resolves.toBeNull();
            expect(mockQuery).not.toHaveBeenCalled();
        });
        it('stores structured provenance only in the private review row', async () => {
            mockQuery.mockResolvedValueOnce({rows:[{id:'review-id',review_required:true}]});
            const provenance={version:1 as const,origin:'generated' as const,candidateHash:'a'.repeat(64),deliveredHash:'b'.repeat(64),decisionHash:'decision',evidenceStatus:'general_guidance_only'};
            await expect(enqueueKnowledgeReview({userId: 'u1', expectedTenantId: 'tenant', history: { answer: 'Safe guidance' },question:'question',recommendation:'private candidate',trigger:'safety_boundary',provenance})).resolves.toBe('review-id');
            expect(mockQuery.mock.calls[0][0]).toContain('review_provenance');
            expect(JSON.parse(mockQuery.mock.calls[0][1][3])).toEqual(provenance);
        });
        it('confirms an ambiguous commit using the same server-generated identity', async () => {
            mockQuery.mockRejectedValueOnce(new Error('connection lost during commit'));
            mockQuery.mockImplementationOnce(async (_sql: string, params: string[]) => ({ rows: [{ id: params[0], review_required:true }], rowCount: 1 }));
            const id = await enqueueKnowledgeReview({ userId: 'u1', expectedTenantId: 'tenant', history: { answer: 'Safe guidance' }, question: 'question', recommendation: 'candidate', trigger: 'no_sources' });
            const operationId = mockQuery.mock.calls[0][1][4];
            expect(operationId).toMatch(/^[0-9a-f-]{36}$/);
            expect(id).toBe(operationId);
            expect(mockQuery.mock.calls[1][1]).toEqual([operationId, 'u1', 'tenant']);
            expect(mockQuery.mock.calls[1][0]).toContain('r.tenant_id IS NOT DISTINCT FROM f.tenant_id');
            expect(mockQuery.mock.calls[1][0]).toContain('f.is_active IS TRUE');
            expect(mockQuery.mock.calls[1][0]).not.toContain('INSERT');
            expect(mockQuery.mock.calls[1][2]).toEqual({ statementTimeoutMs: 500 });
            expect(mockQuery).toHaveBeenCalledTimes(2);
        });

        it.each(['absent', 'unavailable'])('does not reinsert an uncertain review when confirmation is %s', async (mode) => {
            mockQuery.mockRejectedValueOnce(new Error('connection lost'));
            if (mode === 'absent') mockQuery.mockResolvedValueOnce({ rows: [], rowCount: 0 });
            else mockQuery.mockRejectedValueOnce(new Error('database unavailable'));
            await expect(enqueueKnowledgeReview({ userId: 'u1', expectedTenantId: 'tenant', history: { answer: 'Safe guidance' }, question: 'q', recommendation: 'candidate', trigger: 'no_sources' })).resolves.toBeNull();
            expect(mockQuery).toHaveBeenCalledTimes(2);
            expect(mockQuery.mock.calls[1][0]).not.toContain('INSERT');
        });

        it('retains the entire knowledge review and uses the database deadline', async () => {
            mockQuery.mockResolvedValueOnce({ rows: [{ id: 'r', review_required: true }] });
            const recommendation = 'a'.repeat(12000) + ' final evidence';
            await expect(enqueueKnowledgeReview({ userId: 'u1', expectedTenantId: 'tenant', history: { answer: 'Safe guidance' }, question: 'question', recommendation, trigger: 'safety_boundary' })).resolves.toBe('r');
            expect(mockQuery.mock.calls[0][1][1]).toBe(`Question:\nquestion\n\nAnswer:\n${recommendation}`);
            expect(mockQuery.mock.calls[0][2]).toEqual({ statementTimeoutMs: 1500 });
            expect(mockQuery.mock.calls[0][1][7]).toBe('Safe guidance');
        });
    });

    it('queues nothing for a conversation without a farmer', async () => {
        mockQuery.mockResolvedValueOnce({ rows: [] });
        await expect(enqueueAdvisoryReview({ conversationId: 'c2', createdBy: 'u1', recommendation: 'x', trigger: 'no_sources' })).resolves.toBeNull();
    });

    it('never throws, so the farmer still gets the answer', async () => {
        mockQuery.mockRejectedValueOnce(new Error('db down'));
        await expect(enqueueAdvisoryReview({ conversationId: 'c3', createdBy: 'u1', recommendation: 'x', trigger: 'safety_boundary' })).resolves.toBeNull();
    });

    it('preserves the complete recommendation in the text column', async () => {
        mockQuery.mockResolvedValueOnce({ rows: [{ id: 'r4' }] });
        const candidate = 'a'.repeat(12000) + ' withheld evidence';
        await enqueueAdvisoryReview({ conversationId: 'c4', createdBy: 'u1', recommendation: candidate, trigger: 'no_sources' });
        expect(mockQuery.mock.calls[0][1][2]).toBe(candidate);
    });
});
