import { webrtcService, type Room } from '../services/webrtcService';

type Handler = (data: unknown, callback: (response: Record<string, unknown>) => void) => Promise<void> | void;

interface RoomInternals {
    activeRooms: Map<string, Room>;
    setupRoomHandlers(socket: unknown): void;
    cacheRoom(room: Room): Promise<void>;
    syncConsultationStatus(roomId: string, status: string): Promise<void>;
    persistRoomToDb(roomId: string, participantId: string, participant: unknown): Promise<void>;
}

/** An officer's socket that records its handlers and what it sends to a room. */
function officerSocket() {
    const handlers = new Map<string, Handler>();
    const sent: Array<{ room: string; event: string; payload: unknown }> = [];
    const socket = {
        id: 'socket-officer',
        join: jest.fn(),
        on: (event: string, handler: Handler) => handlers.set(event, handler),
        to: (room: string) => ({ emit: (event: string, payload: unknown) => sent.push({ room, event, payload }) }),
    };
    return { socket, handlers, sent };
}

function wire(rooms: Room[]) {
    const service = Object.create(Object.getPrototypeOf(webrtcService)) as RoomInternals;
    service.activeRooms = new Map(rooms.map(room => [room.id, room]));
    jest.spyOn(service, 'cacheRoom').mockResolvedValue();
    jest.spyOn(service, 'syncConsultationStatus').mockResolvedValue();
    jest.spyOn(service, 'persistRoomToDb').mockResolvedValue();
    const fake = officerSocket();
    service.setupRoomHandlers(fake.socket);
    return fake;
}

async function createRoom(handlers: Map<string, Handler>, roomId: string) {
    let response: Record<string, unknown> = {};
    await handlers.get('create-room')?.({ userId: 'officer-1', userName: 'Daniel Banda', roomId }, r => { response = r; });
    return response;
}

const ROOM = 'tele-0123456789abcdef0123456789abcdef';

describe('an officer starting a call', () => {
    it('tells a farmer already waiting on the link that the officer is here, and names them for the officer', async () => {
        const farmer = { id: 'farmer-1', socketId: 'socket-farmer', name: 'Alinafe Kachale' };
        const { handlers, sent } = wire([{
            id: ROOM, hostId: 'farmer-1', participants: new Map([[farmer.id, farmer]]), createdAt: new Date(), isActive: true,
        }]);

        const response = await createRoom(handlers, ROOM);

        expect(sent).toEqual([{ room: ROOM, event: 'user-joined', payload: { userId: 'officer-1', userName: 'Daniel Banda' } }]);
        expect(response).toEqual({ roomId: ROOM, success: true, participants: [farmer] });
    });

    it('sends nothing to an empty new room', async () => {
        const { handlers, sent } = wire([]);

        const response = await createRoom(handlers, ROOM);

        expect(sent).toEqual([]);
        expect(response).toEqual({ roomId: ROOM, success: true, participants: [] });
    });
});
