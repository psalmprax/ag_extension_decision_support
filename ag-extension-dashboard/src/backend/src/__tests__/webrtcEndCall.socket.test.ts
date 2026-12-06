jest.mock('../services/cacheService', () => ({ getCache: () => null }));
jest.mock('../services/prismaService', () => ({
    getPrisma: () => {
        throw new Error('No database in this test');
    },
}));

import { createServer, type Server as HttpServer } from 'http';
import type { AddressInfo } from 'net';
import { Server } from 'socket.io';
import { io as connectClient, type Socket as ClientSocket } from 'socket.io-client';
import { webrtcService, CALL_ENDED_ERROR } from '../services/webrtcService';

/**
 * Ending a call over a real socket.io connection, with the real call handlers. Unit tests call the
 * handlers directly, so they cannot see what socket.io does with a message: it ignores one whose
 * socket has disconnected by the time its handler runs. These tests drive the server the way the
 * app does (useWebRTC's endForEveryone): send, wait for the answer, then disconnect.
 */

const ROOM = 'tele-0123456789abcdef0123456789abcdef';
const ANSWER_MS = 2_000;

let http: HttpServer;
let server: Server;
let url: string;
const clients: ClientSocket[] = [];

beforeAll(async () => {
    http = createServer();
    server = new Server(http);
    // The app's socket authentication sets the signed-in account; here the handshake names it.
    server.use((socket, next) => {
        const { userId, role } = socket.handshake.auth as { userId?: string; role?: string };
        socket.data.user = { userId, role };
        next();
    });
    webrtcService.initialize(server);
    await new Promise<void>(resolve => http.listen(0, '127.0.0.1', resolve));
    url = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
});

afterEach(() => {
    clients.splice(0).forEach(client => client.disconnect());
});

afterAll(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
});

async function signIn(userId: string, role: string): Promise<ClientSocket> {
    const client = connectClient(url, { auth: { userId, role }, transports: ['websocket'], forceNew: true, reconnection: false });
    clients.push(client);
    await new Promise<void>((resolve, reject) => {
        client.once('connect', () => resolve());
        client.once('connect_error', reject);
    });
    return client;
}

function ask(client: ClientSocket, event: string, payload: Record<string, unknown>): Promise<Record<string, unknown>> {
    return client.timeout(ANSWER_MS).emitWithAck(event, payload);
}

/** As useWebRTC ends a call: disconnect only once the server answers, or after the deadline. */
function endForEveryone(client: ClientSocket, userId: string): void {
    client.timeout(ANSWER_MS).emit('end-call', { roomId: ROOM, userId }, () => client.disconnect());
}

describe('ending a call over a real connection', () => {
    it('reaches the farmer and closes the link, even though the officer disconnects straight after', async () => {
        const officer = await signIn('officer-1', 'extension_officer');
        expect(await ask(officer, 'create-room', { userId: 'officer-1', userName: 'Daniel Banda', roomId: ROOM })).toMatchObject({ success: true });
        const farmer = await signIn('farmer-1', 'farmer');
        expect(await ask(farmer, 'join-room', { roomId: ROOM, userId: 'farmer-1', userName: 'Grace Wanjiku' })).toMatchObject({ success: true });
        const told = new Promise<void>(resolve => farmer.once('call-ended', () => resolve()));

        endForEveryone(officer, 'officer-1');

        await told;
        const again = await signIn('farmer-2', 'farmer');
        expect(await ask(again, 'join-room', { roomId: ROOM, userId: 'farmer-2', userName: 'Grace Wanjiku' })).toEqual({ success: false, error: CALL_ENDED_ERROR });
        await new Promise<void>(resolve => (officer.connected ? officer.once('disconnect', () => resolve()) : resolve()));
        expect(officer.connected).toBe(false);
    });

    it('is refused to a farmer in the call, who is answered and stays in it', async () => {
        const room = { roomId: `${ROOM}-2` };
        const officer = await signIn('officer-2', 'extension_officer');
        await ask(officer, 'create-room', { userId: 'officer-2', userName: 'Daniel Banda', ...room });
        const farmer = await signIn('farmer-3', 'farmer');
        await ask(farmer, 'join-room', { ...room, userId: 'farmer-3', userName: 'Grace Wanjiku' });

        expect(await ask(farmer, 'end-call', { ...room, userId: 'officer-2' })).toEqual({ success: false });

        const another = await signIn('farmer-4', 'farmer');
        expect(await ask(another, 'join-room', { ...room, userId: 'farmer-4', userName: 'Amina Okafor' })).toMatchObject({ success: true });
    });
});
