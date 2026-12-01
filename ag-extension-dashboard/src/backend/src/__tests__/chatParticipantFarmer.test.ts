// A farmer account appears in chat_conversations under its farmer record, not its account id.
jest.mock('@/services/databaseService', () => ({ query: jest.fn(), getPool: jest.fn() }));
jest.mock('@/middleware/authorize', () => ({
    authorize: () => (req: { user?: unknown }, _res: unknown, next: () => void) => {
        req.user = { userId: 'account-7', role: 'farmer', email: 'farmer@example.org' };
        next();
    },
}));
jest.mock('@/middleware/subscriptionMiddleware', () => ({ requirePaidPlan: () => (_req: unknown, _res: unknown, next: () => void) => next() }));
jest.mock('@/services/messageAccessService', () => ({
    ...jest.requireActual('@/services/messageAccessService'),
    resolveFarmerId: jest.fn().mockResolvedValue('farmer-record-3'),
}));

import express from 'express';
import request from 'supertest';
import conversationsRouter from '@/routes/chatbot/conversations';
import { query } from '@/services/databaseService';

const mockQuery = query as jest.Mock;
const app = express();
app.use(express.json());
app.use('/api/v1/chatbot', conversationsRouter);

describe('a farmer acting on their own chat thread', () => {
    beforeEach(() => mockQuery.mockReset());

    it('rates it, matched by the farmer record', async () => {
        mockQuery.mockResolvedValueOnce({ rows: [], rowCount: 1 });
        const res = await request(app).post('/api/v1/chatbot/conversations/conv-1/rate').send({ rating: 5 });
        expect(res.status).toBe(200);
        // Before: farmer_id was compared with the account id, so a farmer's rating never saved.
        expect(mockQuery.mock.calls[0][1]).toEqual([5, 'conv-1', 'farmer-record-3', 'account-7']);
    });

    it('renames it, matched by the farmer record', async () => {
        mockQuery.mockResolvedValueOnce({ rows: [{ id: 'conv-1', farmer_id: 'farmer-record-3', officer_id: 'officer-1', title: 'My maize', status: 'active' }], rowCount: 1 });
        const res = await request(app).put('/api/v1/chatbot/conversations/conv-1').send({ title: 'My maize' });
        expect(res.status).toBe(200);
        expect(mockQuery.mock.calls[0][1]).toEqual(['My maize', 'conv-1', 'farmer-record-3', 'account-7']);
    });
});
