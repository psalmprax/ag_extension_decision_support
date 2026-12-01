// Staff mark a farmer chat resolved, or open it again; the dashboard's resolution rate counts it.
jest.mock('@/services/databaseService', () => ({ query: jest.fn(), getPool: jest.fn() }));
jest.mock('@/middleware/authorize', () => ({
    authorize: () => (req: { user?: unknown }, _res: unknown, next: () => void) => {
        req.user = { userId: 'officer-1', role: 'extension_officer', email: 'officer@example.org' };
        next();
    },
}));
jest.mock('@/middleware/subscriptionMiddleware', () => ({ requirePaidPlan: () => (_req: unknown, _res: unknown, next: () => void) => next() }));
jest.mock('@/services/messageAccessService', () => ({
    ...jest.requireActual('@/services/messageAccessService'),
    assertConversationAccess: jest.fn(),
}));

import express from 'express';
import request from 'supertest';
import conversationsRouter from '@/routes/chatbot/conversations';
import { query } from '@/services/databaseService';
import { assertConversationAccess, MessageAccessError } from '@/services/messageAccessService';
import { reopenOnFarmerMessage } from '@/services/chat/threadStatus';

const mockQuery = query as jest.Mock;
const mockAccess = assertConversationAccess as jest.Mock;
const app = express();
app.use(express.json());
app.use('/api/v1/chatbot', conversationsRouter);
const setStatus = (status: unknown) => request(app).put('/api/v1/chatbot/conversations/conv-1/status').send({ status });

beforeEach(() => {
    mockQuery.mockReset();
    mockAccess.mockReset();
    mockAccess.mockResolvedValue({ kind: 'farmer_thread' });
});

describe('marking a farmer chat resolved', () => {
    it('records it as resolved, with when, after checking the officer may open the chat', async () => {
        mockQuery.mockResolvedValueOnce({ rows: [{ status: 'resolved' }], rowCount: 1 });
        const res = await setStatus('resolved');
        expect(res.status).toBe(200);
        expect(res.body.data).toEqual({ id: 'conv-1', status: 'resolved' });
        expect(mockAccess).toHaveBeenCalledWith(expect.objectContaining({ userId: 'officer-1' }), 'conv-1');
        const [sql, params] = mockQuery.mock.calls[0];
        expect(sql).toContain("SET status = $2::text, ended_at = CASE WHEN $2::text = 'resolved' THEN NOW() ELSE NULL END");
        expect(sql).toContain("kind = 'farmer_thread'");
        expect(params).toEqual(['conv-1', 'resolved']);
    });

    it('opens it again', async () => {
        mockQuery.mockResolvedValueOnce({ rows: [{ status: 'active' }], rowCount: 1 });
        expect((await setStatus('active')).body.data.status).toBe('active');
        expect(mockQuery.mock.calls[0][1]).toEqual(['conv-1', 'active']);
    });

    it('refuses another status, an AI chat, and a chat the officer may not open, changing nothing', async () => {
        expect((await setStatus('closed')).status).toBe(400);
        mockAccess.mockResolvedValueOnce({ kind: 'officer_ai' });
        expect((await setStatus('resolved')).status).toBe(400);
        mockAccess.mockRejectedValueOnce(new MessageAccessError('You do not have access to this conversation.', 403));
        expect((await setStatus('resolved')).status).toBe(403);
        expect(mockQuery).not.toHaveBeenCalled();
    });

    it('a farmer writing again reopens only a resolved chat', async () => {
        mockQuery.mockResolvedValueOnce({ rows: [], rowCount: 1 });
        await reopenOnFarmerMessage('conv-1');
        const [sql, params] = mockQuery.mock.calls[0];
        expect(sql).toContain("SET status = 'active', ended_at = NULL WHERE id = $1 AND status = 'resolved'");
        expect(params).toEqual(['conv-1']);
    });
});
