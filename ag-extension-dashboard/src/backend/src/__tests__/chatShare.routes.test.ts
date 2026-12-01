/**
 * Sharing into a farmer–officer chat: the server builds the card from its own record, only
 * into a farmer thread, only the sender's own items, and the AI agronomist's answers come
 * back signed so the person who asked can share them.
 */
process.env.NODE_ENV = 'test';

jest.mock('../services/databaseService', () => ({
    initializeDatabase: jest.fn(),
    getPool: jest.fn(() => null),
    query: jest.fn().mockResolvedValue({ rows: [], rowCount: 0 }),
}));
jest.mock('../services/cacheService', () => ({
    initializeCache: jest.fn(),
    getCache: jest.fn(() => null),
}));
jest.mock('../services/sharedState', () => ({
    incrWindow: jest.fn().mockResolvedValue({ count: 1, resetAt: Date.now() + 60000 }),
    resetWindow: jest.fn(),
    getTtl: jest.fn().mockResolvedValue(null),
    setWithTtl: jest.fn(),
    setNx: jest.fn().mockResolvedValue(true),
    delKey: jest.fn(),
    addToSet: jest.fn().mockResolvedValue(undefined),
    inSet: jest.fn().mockResolvedValue(false),
    __resetSharedStateForTests: jest.fn(),
}));
jest.mock('../services/aiProvider/aiProvider', () => ({
    AIRouter: {
        routeRequest: jest.fn().mockResolvedValue({ text: 'assistant reply', providerUsed: 'mock', modelUsed: 'mock' }),
    },
    AIProviderFactory: {
        getPrimaryProvider: jest.fn(),
        getFallbackProvider: jest.fn(),
    },
    AI_CASCADE_FALLBACK: [],
}));
jest.mock('../services/ragV2Service', () => ({
    RAGV2Service: {
        enhancedSearch: jest.fn().mockResolvedValue({ results: [], citations: [] }),
    },
}));
jest.mock('../services/vectorService', () => ({
    VectorService: {
        hybridSearch: jest.fn().mockResolvedValue([]),
    },
}));
jest.mock('../services/mcpAdapter', () => ({
    createMCPRouter: jest.fn(() => jest.requireActual<typeof import('express')>('express').Router()),
    mcpAdapter: {
        convertToMCPTools: jest.fn().mockReturnValue([]),
        callTool: jest.fn(),
    },
}));
jest.mock('../middleware/usageMiddleware', () => ({
    checkUsageLimit: () => (_req: unknown, _res: unknown, next: () => void) => next(),
}));

import request from 'supertest';
import jwt from 'jsonwebtoken';
import { config } from '../config';
import app from '../app';
import { mockQuery } from './helpers/setupMocks';


const THREAD_ID = '55555555-5555-4555-8555-555555555555';
const OFFICER_ID = 'off-1';
const FARMER_USER_ID = 'farmer-user-1';
const FARMER_RECORD_ID = 'farmer-record-1';

function tokenFor(userId: string, role: string): string {
    return jwt.sign({ userId, email: `${userId}@test.dev`, role }, config.jwt.secret as string, { expiresIn: '1h' });
}

const sqlCalls = () => mockQuery.mock.calls.filter(c => typeof c[0] === 'string') as Array<[string, unknown[]]>;
const inserts = () => sqlCalls().filter(([sql]) => sql.includes('INSERT INTO chat_messages'));

const REPORT_ID = '11111111-1111-4111-8111-111111111111';
const VISIT_ID = '66666666-6666-4666-8666-666666666666';
const OTHER_VISIT_ID = '77777777-7777-4777-8777-777777777777';
const savedCheck = JSON.stringify({
    overallHealth: 'diseased', diseases: [{ disease: 'Late blight', confidence: 0.6 }],
    stepKeys: ['remove_infected', 'clean_tools', 'do_not_move', 'monitor', 'record', 'no_product_from_photo'],
    metadata: { cropType: 'tomato' },
});

/** A conversation of the given kind, and a photo check saved by `checkOwner`. */
function world(kind: 'farmer_thread' | 'officer_ai', checkOwner = OFFICER_ID) {
    mockQuery.mockImplementation((sql: string, params?: unknown[]) => {
        if (typeof sql !== 'string') return Promise.resolve({ rows: [], rowCount: 0 });
        if (sql.includes('FROM farmers WHERE user_id') || sql.includes('FROM farmers f WHERE f.user_id')) {
            return Promise.resolve({ rows: [{ id: FARMER_RECORD_ID }], rowCount: 1 });
        }
        if (sql.includes('SELECT cv.farmer_id, cv.officer_id, cv.kind')) {
            return Promise.resolve({ rows: [{ farmer_id: FARMER_RECORD_ID, officer_id: OFFICER_ID, region: 'North', is_demo: false, kind }], rowCount: 1 });
        }
        if (sql.includes('SELECT kind, farmer_id FROM chat_conversations')) {
            return Promise.resolve({ rows: [{ kind, farmer_id: FARMER_RECORD_ID }], rowCount: 1 });
        }
        if (sql.includes('SELECT farmer_id FROM chat_conversations')) {
            return Promise.resolve({ rows: [{ farmer_id: FARMER_RECORD_ID }], rowCount: 1 });
        }
        if (sql.includes('FROM visits WHERE id = $1 AND farmer_id = $2')) {
            const theirs = params?.[0] === VISIT_ID && params?.[1] === FARMER_RECORD_ID;
            return Promise.resolve({ rows: theirs ? [{ visit_type: 'routine', status: 'scheduled', scheduled_at: '2026-12-03T08:00:00Z', completed_at: null, follow_up_date: null }] : [], rowCount: theirs ? 1 : 0 });
        }
        if (sql.includes("r.type IN ('disease_diagnosis', 'symptom_diagnosis')")) {
            return Promise.resolve({ rows: [{ generated_by: checkOwner, created_at: '2026-12-01T10:00:00Z', content: savedCheck }], rowCount: 1 });
        }
        if (sql.includes('INSERT INTO chat_messages')) {
            return Promise.resolve({
                rows: [{ id: 'm1', conversation_id: params?.[0], role: params?.[1], content: params?.[2], metadata: params?.[4] ? JSON.parse(String(params[4])) : null, created_at: new Date() }],
                rowCount: 1,
            });
        }
        return Promise.resolve({ rows: [], rowCount: 0 });
    });
}

const post = (userId: string, role: string, body: Record<string, unknown>) => request(app)
    .post('/api/chatbot/messages')
    .set('Authorization', `Bearer ${tokenFor(userId, role)}`)
    .send({ conversation_id: THREAD_ID, ...body });

describe('sharing into a farmer–officer chat', () => {
    beforeEach(() => {
        mockQuery.mockReset();
        mockQuery.mockResolvedValue({ rows: [], rowCount: 0 });
    });

    it("puts the card for the officer's own photo check on the message, built from the saved check", async () => {
        world('farmer_thread');
        const res = await post(OFFICER_ID, 'extension_officer', { share: { kind: 'diagnosis', id: REPORT_ID } });

        expect(res.status).toBe(201);
        const [, params] = inserts()[0];
        expect(params[2]).toBe('Shared a photo check');
        expect(JSON.parse(String(params[4])).share).toMatchObject({
            kind: 'diagnosis', crop: 'tomato', cause: 'Late blight', confidence: 0.6, stepKeys: expect.arrayContaining(['remove_infected']),
        });
        expect(res.body.data.metadata.share.kind).toBe('diagnosis');
    });

    it("puts a visit with this chat's farmer on the message, and refuses any other visit", async () => {
        world('farmer_thread');
        const res = await post(OFFICER_ID, 'extension_officer', { share: { kind: 'visit', id: VISIT_ID, farmerId: 'someone-else' } });
        expect(res.status).toBe(201);
        expect(inserts()[0][1][2]).toBe('Shared a visit');
        expect(res.body.data.metadata.share).toMatchObject({ kind: 'visit', visitType: 'routine', status: 'scheduled' });
        expect(sqlCalls().find(([sql]) => sql.includes('FROM visits'))?.[1]).toEqual([VISIT_ID, FARMER_RECORD_ID]);
        expect(sqlCalls().some(([sql]) => sql.includes("SET status = 'active'"))).toBe(false);

        mockQuery.mockClear();
        expect((await post(OFFICER_ID, 'extension_officer', { content: 'Our visit', share: { kind: 'visit', id: OTHER_VISIT_ID } })).status).toBe(404);
        expect(inserts()).toHaveLength(0);
    });

    it("lets a farmer share where they are, and keeps the officer's words when there are any", async () => {
        world('farmer_thread');
        const res = await post(FARMER_USER_ID, 'farmer', { content: 'The yellow patch is here', share: { kind: 'location', lat: -0.303123, lng: 36.080987, accuracy: 9 } });
        expect(res.status).toBe(201);
        expect(inserts()[0][1][2]).toBe('The yellow patch is here');
        expect(res.body.data.metadata.share).toMatchObject({ kind: 'location', lat: -0.30312, lng: 36.08099, accuracyM: 9 });
        // The farmer writing again reopens the chat if it was marked resolved.
        expect(sqlCalls().some(([sql]) => sql.includes("SET status = 'active', ended_at = NULL"))).toBe(true);
    });

    it("refuses a photo check that is someone else's, and stores nothing", async () => {
        world('farmer_thread', 'another-officer');
        const res = await post(OFFICER_ID, 'extension_officer', { content: 'See this', share: { kind: 'diagnosis', id: REPORT_ID } });
        expect(res.status).toBe(404);
        expect(inserts()).toHaveLength(0);
    });

    it("never shares into an officer's private AI chat", async () => {
        world('officer_ai');
        const res = await post(OFFICER_ID, 'extension_officer', { share: { kind: 'diagnosis', id: REPORT_ID } });
        expect(res.status).toBe(400);
        expect(inserts()).toHaveLength(0);
    });

    it('refuses a share it cannot read, and an answer token made for someone else', async () => {
        world('farmer_thread');
        expect((await post(OFFICER_ID, 'extension_officer', { share: { kind: 'diagnosis', id: 'not-an-id' } })).status).toBe(400);
        const { signAnswerForSharing } = await import('../services/chat/shareToken');
        const theirs = signAnswerForSharing('someone-else', {
            from: 'knowledge', question: 'Q', answer: 'Keep the canopy dry.', sources: [], basis: 'general',
        });
        expect((await post(FARMER_USER_ID, 'farmer', { share: { kind: 'answer', token: theirs } })).status).toBe(404);
        expect(inserts()).toHaveLength(0);
    });

    it("signs the AI agronomist's answer for the person who asked, so they can share it", async () => {
        world('officer_ai');
        const res = await request(app)
            .post('/api/chatbot/completions')
            .set('Authorization', `Bearer ${tokenFor(OFFICER_ID, 'extension_officer')}`)
            .send({ message: 'What causes maize streak?', conversation_id: THREAD_ID });

        expect(res.status).toBe(200);
        const { readSharedAnswer } = await import('../services/chat/shareToken');
        expect(readSharedAnswer(res.body.data.shareToken, OFFICER_ID)).toMatchObject({
            kind: 'answer', from: 'ai_agronomist', question: 'What causes maize streak?', answer: expect.stringContaining('assistant reply'),
        });
        expect(readSharedAnswer(res.body.data.shareToken, FARMER_USER_ID)).toBeNull();
    });

    it('takes the shared card away when its message is withdrawn', async () => {
        mockQuery.mockImplementation((sql: string) => {
            if (typeof sql === 'string' && sql.includes('SELECT m.* FROM chat_messages m')) {
                return Promise.resolve({ rows: [{ id: 'm1', conversation_id: THREAD_ID, role: 'officer', metadata: { senderId: OFFICER_ID }, created_at: new Date() }], rowCount: 1 });
            }
            if (typeof sql === 'string' && sql.includes('SELECT cv.farmer_id, cv.officer_id, cv.kind')) {
                return Promise.resolve({ rows: [{ farmer_id: FARMER_RECORD_ID, officer_id: OFFICER_ID, region: 'North', is_demo: false, kind: 'farmer_thread' }], rowCount: 1 });
            }
            return Promise.resolve({ rows: [], rowCount: 0 });
        });
        const res = await request(app)
            .delete('/api/chatbot/messages/m1')
            .set('Authorization', `Bearer ${tokenFor(OFFICER_ID, 'extension_officer')}`);
        expect(res.status).toBe(200);
        expect(sqlCalls().find(([sql]) => sql.includes("content='[deleted]'"))?.[0]).toContain("- 'share'");
    });
});
