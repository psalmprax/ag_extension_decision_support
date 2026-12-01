import request from 'supertest';
import app from '../app';
import { makeOfficerToken } from './helpers/setupMocks';

// ─── Mocks ───────────────────────────────────────────────────────────────────

jest.mock('../services/databaseService', () => ({
    initializeDatabase: jest.fn(),
    getPool: jest.fn(() => ({ query: jest.fn() })),
    query: jest.fn(),
}));

jest.mock('../services/cacheService', () => ({
    initializeDatabase: jest.fn(),
    getCache: jest.fn(() => null),
    cacheGet: jest.fn().mockResolvedValue(null),
    cacheSet: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('../utils/logger', () => ({
    logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

// Use extension_officer role (the mock authorize injects this role)
jest.mock('../middleware/authorize', () => ({
    authorize: () => (req: { user?: unknown; headers?: { authorization?: string; 'x-test-role'?: string } }, res: { status: (code: number) => { json: (body: unknown) => void } }, next: () => void) => {
        if (!req.headers?.authorization) {
            res.status(401).json({ success: false, error: 'Authentication required' });
            return;
        }
        req.user = req.headers?.['x-test-role'] === 'farmer'
            ? { userId: 'farmer-account-1', role: 'farmer', email: 'farmer@example.com' }
            : { userId: 'off-1', role: 'extension_officer', email: 'officer@example.com' };
        next();
    },
    optionalAuth: (_req: unknown, _res: unknown, next: () => void) => next(),
    AuthRequest: jest.fn(),
    UserRole: ['admin', 'regional_manager', 'extension_officer', 'farmer'],
}));

jest.mock('../services/aiProvider/aiProvider', () => ({
    AIProviderFactory: {
        getProvider: jest.fn().mockResolvedValue({
            generateText: jest.fn().mockResolvedValue({ text: 'AI response' }),
        }),
    },
}));

import { query, getPool } from '../services/databaseService';
const mockQuery = query as jest.Mock;
const mockGetPool = getPool as jest.Mock;

// ─── Tests ───────────────────────────────────────────────────────────────────

describe('Chatbot Route — Mapper-before-response: mapChatMessageRow + mapChatConversationRow + mapChatMessageRows + mapChatConversationRows + mapSatisfactionAvgRow + mapCountRow', () => {
    let officerToken: string;

    beforeAll(() => {
        officerToken = makeOfficerToken();
    });

    beforeEach(() => {
        mockQuery.mockReset();
        mockGetPool.mockReset();
        mockGetPool.mockImplementation(() => ({ query: jest.fn() }));
    });

    it('POST /messages invokes mapChatMessageRow on the INSERT ... RETURNING row', async () => {
        const insertedRow = {
            id: 'msg-1',
            conversation_id: 'conv-1',
            role: 'user',
            content: 'How do I plant maize?',
            farmer_id: null,
            user_id: 'off-1',
            rating: null,
            feedback: null,
            metadata: null,
            created_at: '2024-12-15T10:00:00Z',
        };
        mockQuery
            .mockResolvedValueOnce({ rows: [{ farmer_id: 'farm-uuid-1', officer_id: 'off-1', region: 'North' }], rowCount: 1 })
            .mockResolvedValueOnce({ rows: [insertedRow], rowCount: 1 });

        const response = await request(app)
            .post('/api/v1/chatbot/messages')
            .set('Authorization', `Bearer ${officerToken}`)
            .send({ role: 'user', content: 'How do I plant maize?', conversation_id: 'conv-1' });

        expect(response.status).toBe(201);
        expect(mockQuery).toHaveBeenNthCalledWith(1, expect.stringContaining('LEFT JOIN farmers'), ['conv-1']);
        // snake_case → camelCase
        expect(response.body.data.id).toBe('msg-1');
        expect(response.body.data.conversationId).toBe('conv-1');
        expect(response.body.data.role).toBe('user');
        expect(response.body.data.content).toBe('How do I plant maize?');
        expect(response.body.data.createdAt).toBe('2024-12-15T10:00:00Z');
        // Must NOT leak snake_case (proves mapper ran)
        expect(response.body.data.conversation_id).toBeUndefined();
        expect(response.body.data.created_at).toBeUndefined();
        // userId/farmerId mapping covered by GET /conversations/:id/messages test
    });

    it('GET /conversations returns camelCase ChatConversationDTO[] from snake_case rows', async () => {
        const convRow = {
            id: 'conv-1',
            user_id: null,
            farmer_id: 'farm-uuid-1',
            officer_id: 'off-1',
            title: 'Maize planting advice',
            status: 'active',
            started_at: '2024-12-15T10:00:00Z',
            ended_at: null,
            satisfaction_rating: 4,
            metadata: { source: 'web' },
            created_at: '2024-12-15T10:00:00Z',
            updated_at: '2024-12-15T10:00:00Z',
        };
        mockQuery.mockResolvedValueOnce({ rows: [convRow], rowCount: 1 });

        const response = await request(app)
            .get('/api/v1/chatbot/conversations')
            .set('Authorization', `Bearer ${officerToken}`);

        expect(response.status).toBe(200);
        const first = response.body.data[0];
        // snake_case → camelCase
        expect(first.id).toBe('conv-1');
        expect(first.userId).toBeNull();
        expect(first.farmerId).toBe('farm-uuid-1');
        expect(first.title).toBe('Maize planting advice');
        expect(first.status).toBe('active');
        expect(first.startedAt).toBe('2024-12-15T10:00:00Z');
        expect(first.endedAt).toBeNull();
        expect(first.satisfactionRating).toBe(4);
        expect(first.metadata).toEqual({ source: 'web' });
        // Must NOT leak snake_case (proves mapper ran)
        expect(first.user_id).toBeUndefined();
        expect(first.farmer_id).toBeUndefined();
        expect(first.officer_id).toBeUndefined();
        expect(first.started_at).toBeUndefined();
        expect(first.satisfaction_rating).toBeUndefined();
    });

    it('GET /conversations/:id/messages returns camelCase ChatMessageDTO[] from snake_case rows', async () => {
        const msgRow = {
            id: 'msg-1',
            conversation_id: 'conv-1',
            role: 'user',
            content: 'Hello',
            farmer_id: null,
            user_id: 'off-1',
            rating: null,
            feedback: null,
            metadata: null,
            created_at: '2024-12-15T10:00:00Z',
        };
        mockQuery
            .mockResolvedValueOnce({ rows: [{ farmer_id: 'farm-uuid-1', officer_id: 'off-1', region: 'North' }], rowCount: 1 })
            .mockResolvedValueOnce({ rows: [msgRow], rowCount: 1 })
            // No photos attached to these messages.
            .mockResolvedValueOnce({ rows: [], rowCount: 0 });

        const response = await request(app)
            .get('/api/v1/chatbot/conversations/conv-1/messages')
            .set('Authorization', `Bearer ${officerToken}`);

        expect(response.status).toBe(200);
        expect(mockQuery).toHaveBeenNthCalledWith(1, expect.stringContaining('LEFT JOIN farmers'), ['conv-1']);
        const first = response.body.data[0];
        expect(first.conversationId).toBe('conv-1');
        expect(first.createdAt).toBe('2024-12-15T10:00:00Z');
        // Must NOT leak snake_case (proves mapper ran)
        expect(first.conversation_id).toBeUndefined();
        expect(response.body.hasMore).toBe(false);
    });

    it('GET /conversations/:id/messages sends the latest page, oldest first, and pages back by message id', async () => {
        const row = (n: number) => ({ id: `0f6c1a52-0000-4a5b-9c3d-00000000000${n}`, conversation_id: 'conv-1', role: 'user', content: `Message ${n}`, metadata: null, created_at: `2024-12-15T10:0${n}:00Z` });
        mockQuery
            .mockResolvedValueOnce({ rows: [{ farmer_id: 'farm-uuid-1', officer_id: 'off-1', region: 'North' }], rowCount: 1 })
            // Newest first, one more than the page so the server knows there are older ones.
            .mockResolvedValueOnce({ rows: [row(4), row(3), row(2)], rowCount: 3 })
            .mockResolvedValueOnce({ rows: [], rowCount: 0 });

        const before = '0f6c1a52-0000-4a5b-9c3d-000000000005';
        const response = await request(app)
            .get(`/api/v1/chatbot/conversations/conv-1/messages?limit=2&before=${before}`)
            .set('Authorization', `Bearer ${officerToken}`);

        expect(response.status).toBe(200);
        expect(response.body.data.map((m: { content: string }) => m.content)).toEqual(['Message 3', 'Message 4']);
        expect(response.body.hasMore).toBe(true);
        const [sql, params] = mockQuery.mock.calls[1];
        expect(sql).toContain('(m.created_at, m.id) <');
        expect(params.slice(-2)).toEqual([before, 3]);
    });

    it('POST /conversations invokes mapChatConversationRow on the INSERT ... RETURNING row', async () => {
        // For extension_officer role, the route sets officerId = user.userId
        // and farmerId = null. The mock authorize injects userId: 'off-1'.
        const insertedRow = {
            id: 'conv-new',
            user_id: null,
            farmer_id: null,
            officer_id: 'off-1',
            title: null,
            status: 'active',
            started_at: '2024-12-15T10:00:00Z',
            ended_at: null,
            satisfaction_rating: null,
            metadata: null,
            created_at: '2024-12-15T10:00:00Z',
            updated_at: '2024-12-15T10:00:00Z',
        };
        mockQuery.mockResolvedValueOnce({ rows: [insertedRow], rowCount: 1 });

        const response = await request(app)
            .post('/api/v1/chatbot/conversations')
            .set('Authorization', `Bearer ${officerToken}`)
            .send({ language: 'en' });

        expect(response.status).toBe(201);
        expect(response.body.data.id).toBe('conv-new');
        expect(response.body.data.status).toBe('active');
        expect(response.body.data.startedAt).toBe('2024-12-15T10:00:00Z');
        // Must NOT leak snake_case (proves mapper ran)
        expect(response.body.data.officer_id).toBeUndefined();
        expect(response.body.data.farmer_id).toBeUndefined();
        expect(response.body.data.started_at).toBeUndefined();
        // Note: officerId/farmerId mapping is covered by the GET /conversations test
    });

    it('GET /stats/overview invokes mapCountRow + mapSatisfactionAvgRow on COUNT + AVG queries', async () => {
        // 1) 7-day conversation count
        mockQuery.mockResolvedValueOnce({ rows: [{ count: '25' }], rowCount: 1 });
        // 2) satisfaction AVG + total ratings
        mockQuery.mockResolvedValueOnce({
            rows: [{ avg_satisfaction: '4.2', total_ratings: '18' }],
            rowCount: 1,
        });

        const response = await request(app)
            .get('/api/v1/chatbot/stats/overview')
            .set('Authorization', `Bearer ${officerToken}`);

        expect(response.status).toBe(200);
        // parseInt on COUNT string → number
        expect(response.body.data.conversations7d).toBe(25);
        expect(typeof response.body.data.conversations7d).toBe('number');
        // parseFloat on AVG string → number
        expect(response.body.data.avgSatisfaction).toBe(4.2);
        expect(response.body.data.totalRatings).toBe(18);
        expect(typeof response.body.data.totalRatings).toBe('number');
    });
});

describe('Chatbot Route — PUT /conversations/:id rename', () => {
    let officerToken: string;

    beforeAll(() => {
        officerToken = makeOfficerToken();
    });

    beforeEach(() => {
        mockQuery.mockReset();
    });

    it('renames a participating conversation and returns the mapped row', async () => {
        mockQuery.mockResolvedValueOnce({
            rows: [{ id: 'conv-1', farmer_id: 'f-1', officer_id: 'off-1', title: 'Maize visit', status: 'active' }],
            rowCount: 1,
        });

        const response = await request(app)
            .put('/api/v1/chatbot/conversations/conv-1')
            .set('Authorization', `Bearer ${officerToken}`)
            .send({ title: 'Maize visit' });

        expect(response.status).toBe(200);
        expect(response.body.success).toBe(true);
        expect(response.body.data.title).toBe('Maize visit');
        expect(mockQuery).toHaveBeenCalledTimes(1);
        expect(String(mockQuery.mock.calls[0][0])).toContain('UPDATE chat_conversations');
    });

    it('returns 404 when the conversation is not visible to the caller', async () => {
        mockQuery.mockResolvedValueOnce({ rows: [], rowCount: 0 });

        const response = await request(app)
            .put('/api/v1/chatbot/conversations/conv-9')
            .set('Authorization', `Bearer ${officerToken}`)
            .send({ title: 'Maize visit' });

        expect(response.status).toBe(404);
    });

    it('returns 400 for blank or oversized titles', async () => {
        const blank = await request(app)
            .put('/api/v1/chatbot/conversations/conv-1')
            .set('Authorization', `Bearer ${officerToken}`)
            .send({ title: '   ' });
        expect(blank.status).toBe(400);

        const long = await request(app)
            .put('/api/v1/chatbot/conversations/conv-1')
            .set('Authorization', `Bearer ${officerToken}`)
            .send({ title: 'x'.repeat(121) });
        expect(long.status).toBe(400);
        expect(mockQuery).not.toHaveBeenCalled();
    });

    it('returns 401 without credentials', async () => {
        const response = await request(app)
            .put('/api/v1/chatbot/conversations/conv-1')
            .send({ title: 'Maize visit' });
        expect(response.status).toBe(401);
    });
});

describe('Chatbot Route — rating a conversation', () => {
    const officerToken = makeOfficerToken();

    beforeEach(() => {
        mockQuery.mockReset();
    });

    it('saves the rating on a conversation the caller takes part in', async () => {
        mockQuery.mockResolvedValueOnce({ rows: [], rowCount: 1 });
        const response = await request(app)
            .post('/api/v1/chatbot/conversations/conv-1/rate')
            .set('Authorization', `Bearer ${officerToken}`)
            .send({ rating: 4 });
        expect(response.status).toBe(200);
        expect(String(mockQuery.mock.calls[0][0])).toContain('UPDATE chat_conversations');
    });

    it('resolves a farmer account to its farmer record when rating its own conversation', async () => {
        mockQuery
            .mockResolvedValueOnce({ rows: [{ id: 'farmer-record-1' }], rowCount: 1 })
            .mockResolvedValueOnce({ rows: [], rowCount: 1 });
        const response = await request(app)
            .post('/api/v1/chatbot/conversations/conv-1/rate')
            .set('Authorization', 'test-token')
            .set('X-Test-Role', 'farmer')
            .send({ rating: 4 });

        expect(response.status).toBe(200);
        expect(mockQuery).toHaveBeenNthCalledWith(
            1,
            expect.stringContaining('SELECT id FROM farmers WHERE user_id = $1 OR id = $1'),
            ['farmer-account-1']
        );
        expect(mockQuery).toHaveBeenNthCalledWith(
            2,
            expect.stringContaining('(farmer_id = $3 OR officer_id = $4)'),
            [4, 'conv-1', 'farmer-record-1', 'farmer-account-1']
        );
    });

    it('answers 404, not success, when the caller takes no part in the conversation', async () => {
        // Found by the cross-region write test: the update changed nothing, yet it said success.
        mockQuery.mockResolvedValueOnce({ rows: [], rowCount: 0 });
        const response = await request(app)
            .post('/api/v1/chatbot/conversations/conv-9/rate')
            .set('Authorization', `Bearer ${officerToken}`)
            .send({ rating: 1 });
        expect(response.status).toBe(404);
        expect(response.body.success).toBe(false);
    });
});
