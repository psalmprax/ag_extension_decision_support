/**
 * A socket gets the same demo flag as an HTTP request: the account's, not the token's. And no
 * socket can broadcast a notification to everyone or report an officer's location.
 */
import http from 'http';
import jwt from 'jsonwebtoken';
import { Server } from 'socket.io';
import { io as connect, type Socket as ClientSocket } from 'socket.io-client';
import { config } from '@/config';

jest.mock('@/services/databaseService', () => ({ query: jest.fn() }));
jest.mock('@/utils/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));
jest.mock('@/services/messageAccessService', () => ({
    assertConversationAccess: jest.fn().mockRejectedValue(new Error('not a demo conversation')),
    messageAccessErrorDetail: (error: unknown) => String(error),
}));

import { query } from '@/services/databaseService';
import { assertConversationAccess } from '@/services/messageAccessService';
import { initializeSocketHandlers } from '@/services/socketService';

let server: http.Server;
let io: Server;
let url: string;
const clients: ClientSocket[] = [];

beforeAll(async () => {
    server = http.createServer();
    io = new Server(server);
    initializeSocketHandlers(io);
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});

afterEach(() => {
    while (clients.length) clients.pop()!.close();
});

afterAll(async () => {
    io.close();
    await new Promise<void>(resolve => server.close(() => resolve()));
});

let counter = 0;
async function socketFor(isDemoAccount: boolean): Promise<ClientSocket> {
    counter += 1;
    // A token as login signs it: no demo claim.
    const token = jwt.sign({ userId: `admin-${counter}`, email: 'admin@agridemo.com', role: 'admin' }, config.jwt.secret as string, { expiresIn: '1h' });
    jest.mocked(query).mockImplementation((async (sql: string) => (/FROM user_sessions/.test(sql)
        ? { rows: [{ is_revoked: false, is_active: true, expires_at: '2099-01-01T00:00:00Z', is_demo: isDemoAccount }], rowCount: 1 }
        : { rows: [], rowCount: 0 })) as never);
    const client = connect(url, { auth: { token }, transports: ['websocket'], forceNew: true });
    clients.push(client);
    await new Promise<void>((resolve, reject) => {
        client.once('connect', () => resolve());
        client.once('connect_error', reject);
    });
    return client;
}

describe('a socket for an administrator account kept as a demo', () => {
    it('asks for conversations as a demo viewer', async () => {
        const socket = await socketFor(true);
        const denied = new Promise(resolve => socket.once('conversation_access_denied', resolve));
        socket.emit('join_conversation', 'conversation-1');
        await denied;
        expect(assertConversationAccess).toHaveBeenLastCalledWith(expect.objectContaining({ role: 'admin', isDemo: true }), 'conversation-1');
    });

    it('a real administrator\'s socket is not a demo one', async () => {
        const socket = await socketFor(false);
        const denied = new Promise(resolve => socket.once('conversation_access_denied', resolve));
        socket.emit('join_conversation', 'conversation-2');
        await denied;
        expect(assertConversationAccess).toHaveBeenLastCalledWith(expect.objectContaining({ isDemo: false }), 'conversation-2');
    });
});

describe('events no client sends', () => {
    it('an administrator cannot broadcast a notification to every user, nor report an officer\'s location', async () => {
        const admin = await socketFor(false);
        const listener = await socketFor(false);
        const received: string[] = [];
        listener.on('notification', () => received.push('notification'));
        listener.on('officer_location', () => received.push('officer_location'));
        admin.emit('alert', { type: 'info', message: 'Click this link to renew your account' });
        admin.emit('location_update', { userId: 'officer-1', lat: 0, lng: 0 });
        // A round trip on the same connection: anything emitted before it has been handled.
        const denied = new Promise(resolve => admin.once('conversation_access_denied', resolve));
        admin.emit('join_conversation', 'conversation-3');
        await denied;
        await new Promise(resolve => setTimeout(resolve, 50));
        expect(received).toEqual([]);
    });
});

describe('inside a conversation', () => {
    it('a member cannot relay a message (it would be neither stored nor checked), and typing names the socket\'s own user', async () => {
        jest.mocked(assertConversationAccess).mockResolvedValue(undefined as never);
        try {
            const sender = await socketFor(false);
            const other = await socketFor(false);
            for (const socket of [sender, other]) {
                const joined = new Promise(resolve => setTimeout(resolve, 100));
                socket.emit('join_conversation', 'conversation-9');
                await joined;
            }
            const messages: unknown[] = [];
            other.on('new_message', message => messages.push(message));
            const typing = new Promise(resolve => other.once('user_typing', resolve));
            sender.emit('chat_message', { conversationId: 'conversation-9', message: { role: 'officer', content: 'Spray 200 ml per tank' } });
            sender.emit('typing', { conversationId: 'conversation-9', userId: 'someone-else' });
            expect(await typing).toBe(`admin-${counter - 1}`);
            await new Promise(resolve => setTimeout(resolve, 50));
            expect(messages).toEqual([]);
        } finally {
            jest.mocked(assertConversationAccess).mockRejectedValue(new Error('not a demo conversation'));
        }
    });
});
