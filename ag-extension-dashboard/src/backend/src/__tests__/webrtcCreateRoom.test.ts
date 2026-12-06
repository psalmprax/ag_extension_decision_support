jest.mock('../services/cacheService', () => ({ getCache: () => null }));

import { webrtcService, CALL_ENDED_ERROR, type Room, type VideoConsultation } from '../services/webrtcService';

type Callback = (response: Record<string, unknown>) => void;
type Handler = (data: unknown, callback?: Callback) => Promise<void> | void;
type Participant = { id: string; socketId: string; name: string };

/**
 * The service's private room handling, as these tests drive it. The methods are private, so this
 * shape cannot be checked against the class by the compiler; each test exercises it end to end.
 */
interface RoomInternals {
    activeRooms: Map<string, Room>;
    endedRooms: Map<string, number>;
    userSockets: Map<string, string>;
    setupConnectionHandlers(socket: unknown): void;
    setupRoomHandlers(socket: unknown): void;
    setupSignalingHandlers(socket: unknown): void;
    setupCallControlHandlers(socket: unknown): void;
    cacheRoom(room: Room): Promise<void>;
    syncConsultationStatus(roomId: string, status: VideoConsultation['status']): Promise<void>;
    persistRoomToDb(roomId: string, participantId: string, participant: Participant): Promise<void>;
}

/** A socket signed in with a role, that records its handlers, the rooms it joined and what it sends to a room. */
function fakeSocket(id: string, role: string) {
    const handlers = new Map<string, Handler>();
    const sent: Array<{ room: string; event: string; payload: unknown }> = [];
    const rooms = new Set<string>();
    const socket = {
        id,
        data: { user: { userId: `${id}-account`, role } },
        rooms,
        join: (room: string) => { rooms.add(room); },
        leave: (room: string) => { rooms.delete(room); },
        on: (event: string, handler: Handler) => handlers.set(event, handler),
        to: (room: string) => ({ emit: (event: string, payload: unknown) => sent.push({ room, event, payload }) }),
    };
    return { socket, handlers, sent };
}

function service(rooms: Room[]) {
    const internals = Object.create(Object.getPrototypeOf(webrtcService)) as RoomInternals;
    internals.activeRooms = new Map(rooms.map(room => [room.id, room]));
    internals.endedRooms = new Map();
    internals.userSockets = new Map();
    jest.spyOn(internals, 'cacheRoom').mockResolvedValue();
    jest.spyOn(internals, 'syncConsultationStatus').mockResolvedValue();
    jest.spyOn(internals, 'persistRoomToDb').mockResolvedValue();
    return internals;
}

function connect(internals: RoomInternals, id: string, role = id.includes('farmer') ? 'farmer' : 'extension_officer') {
    const fake = fakeSocket(id, role);
    internals.setupConnectionHandlers(fake.socket);
    internals.setupRoomHandlers(fake.socket);
    internals.setupSignalingHandlers(fake.socket);
    internals.setupCallControlHandlers(fake.socket);
    return fake;
}

async function ask(handlers: Map<string, Handler>, event: string, data: Record<string, unknown>) {
    let response: Record<string, unknown> = {};
    await handlers.get(event)?.(data, r => { response = r; });
    return response;
}

const ROOM = 'tele-0123456789abcdef0123456789abcdef';
const officer = { userId: 'officer-1', userName: 'Daniel Banda', roomId: ROOM };
const farmerJoin = { userId: 'farmer-1', userName: 'Alinafe Kachale', roomId: ROOM };

describe('an officer starting a call', () => {
    it('tells a farmer already waiting on the link that the officer is here, and names them for the officer', async () => {
        const farmer = { id: 'farmer-1', socketId: 'socket-farmer', name: 'Alinafe Kachale' };
        const internals = service([{ id: ROOM, hostId: 'farmer-1', participants: new Map([[farmer.id, farmer]]), createdAt: new Date(), isActive: true }]);
        const { handlers, sent } = connect(internals, 'socket-officer');

        const response = await ask(handlers, 'create-room', officer);

        expect(sent).toEqual([{ room: ROOM, event: 'user-joined', payload: { userId: 'officer-1', userName: 'Daniel Banda' } }]);
        expect(response).toEqual({ roomId: ROOM, success: true, participants: [farmer] });
    });

    it('announces the officer to the room even when no one is listed, for a farmer still connected after the room was dropped', async () => {
        const { handlers, sent } = connect(service([]), 'socket-officer');

        const response = await ask(handlers, 'create-room', officer);

        // socket.io delivers nothing to an empty room; a farmer still in it hears the officer and connects.
        expect(sent).toEqual([{ room: ROOM, event: 'user-joined', payload: { userId: 'officer-1', userName: 'Daniel Banda' } }]);
        expect(response).toEqual({ roomId: ROOM, success: true, participants: [] });
    });

    it('names someone who joined while the room was being saved', async () => {
        const internals = service([]);
        const farmer = { id: 'farmer-1', socketId: 'socket-farmer', name: 'Alinafe Kachale' };
        jest.spyOn(internals, 'persistRoomToDb').mockImplementation(async roomId => {
            internals.activeRooms.get(roomId)?.participants.set(farmer.id, farmer);
        });
        const { handlers } = connect(internals, 'socket-officer');

        const response = await ask(handlers, 'create-room', officer);

        expect(response.participants).toEqual([farmer]);
    });
});

describe('a call ended for everyone', () => {
    it('cannot be joined again through the old link, nor started again under the same id', async () => {
        const internals = service([]);
        const host = connect(internals, 'socket-officer');
        await ask(host.handlers, 'create-room', officer);
        await host.handlers.get('end-call')?.({ roomId: ROOM, userId: 'officer-1' });

        const farmer = connect(internals, 'socket-farmer');
        expect(await ask(farmer.handlers, 'join-room', farmerJoin)).toEqual({ success: false, error: CALL_ENDED_ERROR });
        expect(await ask(host.handlers, 'create-room', officer)).toEqual({ success: false, error: CALL_ENDED_ERROR });
        // No empty room was made for the old link to wait in.
        expect(internals.activeRooms.get(ROOM)?.participants.size ?? 0).toBe(0);
    });

    it('can only be ended by someone in the call', async () => {
        const internals = service([]);
        const host = connect(internals, 'socket-officer');
        await ask(host.handlers, 'create-room', officer);

        const outsider = connect(internals, 'socket-outsider');
        await outsider.handlers.get('end-call')?.({ roomId: ROOM, userId: 'someone' });

        const farmer = connect(internals, 'socket-farmer');
        expect(await ask(farmer.handlers, 'join-room', farmerJoin)).toMatchObject({ success: true });
    });

    it('cannot be ended by a farmer in it, whatever id the message claims: they can only leave', async () => {
        const internals = service([]);
        const host = connect(internals, 'socket-officer');
        await ask(host.handlers, 'create-room', officer);
        const farmer = connect(internals, 'socket-farmer');
        await ask(farmer.handlers, 'join-room', farmerJoin);

        await farmer.handlers.get('end-call')?.({ roomId: ROOM, userId: 'officer-1' });

        expect(internals.endedRooms.has(ROOM)).toBe(false);
        expect(await ask(connect(internals, 'socket-farmer-2').handlers, 'join-room', farmerJoin)).toMatchObject({ success: true });
        expect(await ask(host.handlers, 'create-room', officer)).toMatchObject({ success: true });
    });

    it('answers only once the call is ended, and answers a refusal too, so the caller never waits for nothing', async () => {
        const internals = service([]);
        const host = connect(internals, 'socket-officer');
        await ask(host.handlers, 'create-room', officer);
        const farmer = connect(internals, 'socket-farmer');
        await ask(farmer.handlers, 'join-room', farmerJoin);

        expect(await ask(farmer.handlers, 'end-call', { roomId: ROOM, userId: 'farmer-1' })).toEqual({ success: false });
        expect(await ask(host.handlers, 'end-call', { roomId: ROOM, userId: 'officer-1' })).toEqual({ success: true });
        expect(internals.endedRooms.has(ROOM)).toBe(true);
    });

    it('tells everyone and answers without waiting for the shared cache, and refuses the link at once', async () => {
        const internals = service([]);
        const host = connect(internals, 'socket-officer');
        await ask(host.handlers, 'create-room', officer);
        let answer: Record<string, unknown> | null = null;

        // The handler is not awaited: a slow cache must not hold the answer back.
        void host.handlers.get('end-call')?.({ roomId: ROOM, userId: 'officer-1' }, r => { answer = r; });

        expect(answer).toEqual({ success: true });
        expect(internals.endedRooms.has(ROOM)).toBe(true);
    });

    it('can be ended by an officer whose account still has the legacy agent role', async () => {
        const internals = service([]);
        const host = connect(internals, 'socket-officer', 'agent');
        await ask(host.handlers, 'create-room', officer);

        expect(await ask(host.handlers, 'end-call', { roomId: ROOM, userId: 'officer-1' })).toEqual({ success: true });
    });
});

describe('a participant who reconnects', () => {
    it('stays in the call when the server notices their old connection is gone only after they rejoined', async () => {
        const internals = service([]);
        const host = connect(internals, 'socket-officer');
        await ask(host.handlers, 'create-room', officer);
        const before = connect(internals, 'socket-farmer-old');
        before.handlers.get('register')?.('farmer-1');
        await ask(before.handlers, 'join-room', farmerJoin);

        const after = connect(internals, 'socket-farmer-new');
        after.handlers.get('register')?.('farmer-1');
        await ask(after.handlers, 'join-room', farmerJoin);
        await before.handlers.get('disconnect')?.(undefined);

        expect(internals.activeRooms.get(ROOM)?.participants.get('farmer-1')?.socketId).toBe('socket-farmer-new');
        expect(before.sent.filter(m => m.event === 'user-left')).toEqual([]);
    });

    it('leaves the call when the connection that drops is still theirs', async () => {
        const internals = service([]);
        const host = connect(internals, 'socket-officer');
        await ask(host.handlers, 'create-room', officer);
        const farmer = connect(internals, 'socket-farmer');
        farmer.handlers.get('register')?.('farmer-1');
        await ask(farmer.handlers, 'join-room', farmerJoin);

        await farmer.handlers.get('disconnect')?.(undefined);

        expect(internals.activeRooms.get(ROOM)?.participants.has('farmer-1')).toBe(false);
        expect(farmer.sent).toContainEqual({ room: ROOM, event: 'user-left', payload: { userId: 'farmer-1' } });
    });
});

describe('signalling between two people in a call', () => {
    const offer = { type: 'offer', sdp: 'v=0' };

    async function threeInACall() {
        const internals = service([]);
        const host = connect(internals, 'socket-officer');
        await ask(host.handlers, 'create-room', officer);
        await ask(connect(internals, 'socket-farmer').handlers, 'join-room', farmerJoin);
        await ask(connect(internals, 'socket-expert').handlers, 'join-room', { userId: 'expert-1', userName: 'Wanjiru Kamau', roomId: ROOM });
        return host;
    }

    it('goes only to the person it names, so no one else replaces a working connection', async () => {
        const host = await threeInACall();
        host.sent.length = 0;

        host.handlers.get('offer')?.({ roomId: ROOM, offer, from: 'officer-1', to: 'farmer-1' });
        host.handlers.get('ice-candidate')?.({ roomId: ROOM, candidate: { candidate: 'c' }, from: 'officer-1', to: 'expert-1' });

        expect(host.sent).toEqual([
            { room: 'socket-farmer', event: 'offer', payload: { offer, from: 'officer-1', to: 'farmer-1' } },
            { room: 'socket-expert', event: 'ice-candidate', payload: { candidate: { candidate: 'c' }, from: 'officer-1', to: 'expert-1' } },
        ]);
    });

    it('is not relayed from someone who is not in the call', async () => {
        const internals = service([]);
        await ask(connect(internals, 'socket-officer').handlers, 'create-room', officer);
        const outsider = connect(internals, 'socket-outsider');

        outsider.handlers.get('offer')?.({ roomId: ROOM, offer, from: 'someone', to: 'officer-1' });

        expect(outsider.sent).toEqual([]);
    });

    it('goes to the room, still naming the person, when this server does not know their connection', async () => {
        const host = await threeInACall();
        host.sent.length = 0;

        host.handlers.get('answer')?.({ roomId: ROOM, answer: offer, from: 'officer-1', to: 'someone-on-another-server' });
        host.handlers.get('answer')?.({ roomId: ROOM, answer: offer, from: 'officer-1' });

        expect(host.sent).toEqual([
            { room: ROOM, event: 'answer', payload: { answer: offer, from: 'officer-1', to: 'someone-on-another-server' } },
            { room: ROOM, event: 'answer', payload: { answer: offer, from: 'officer-1' } },
        ]);
    });
});
