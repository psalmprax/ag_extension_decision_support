import { webrtcService, type Room } from '../services/webrtcService';

type Handler = (data: unknown) => Promise<void> | void;

/** A socket that records its handlers and what it sends to a room. */
function fakeSocket(rooms: string[]) {
    const handlers = new Map<string, Handler>();
    const sent: Array<{ room: string; event: string; payload: unknown }> = [];
    const socket = {
        id: 'socket-officer',
        rooms: new Set(rooms),
        on: (event: string, handler: Handler) => handlers.set(event, handler),
        to: (room: string) => ({ emit: (event: string, payload: unknown) => sent.push({ room, event, payload }) }),
    };
    return { socket, handlers, sent };
}

const room: Room = {
    id: 'farmer-1',
    hostId: 'officer-1',
    participants: new Map([['officer-1', { id: 'officer-1', socketId: 'socket-officer', name: 'Daniel Banda' }]]),
    createdAt: new Date(),
    isActive: true,
};

function wire(rooms: string[]) {
    const service = Object.create(Object.getPrototypeOf(webrtcService)) as typeof webrtcService;
    jest.spyOn(service, 'getRoom').mockResolvedValue(room);
    const fake = fakeSocket(rooms);
    (service as unknown as { setupCallControlHandlers(socket: unknown): void }).setupCallControlHandlers(fake.socket);
    return fake;
}

describe('telling a call that a frame was captured', () => {
    it('tells the others in the room, under the name the server has for the sender', async () => {
        const { handlers, sent } = wire(['farmer-1']);
        await handlers.get('frame-captured')?.({ roomId: 'farmer-1', userName: 'Someone else' });
        expect(sent).toEqual([{ room: 'farmer-1', event: 'frame-captured', payload: { userName: 'Daniel Banda', at: expect.any(String) } }]);
    });

    it('ignores a socket that is not in that room', async () => {
        const { handlers, sent } = wire(['another-room']);
        await handlers.get('frame-captured')?.({ roomId: 'farmer-1' });
        expect(sent).toEqual([]);
    });
});
