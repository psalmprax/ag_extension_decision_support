/* eslint-disable @typescript-eslint/no-explicit-any */
import { Server, Socket } from 'socket.io';
import { logger } from '../utils/logger';
import { v4 as uuidv4 } from 'uuid';
import { getPrisma } from './prismaService';
import { effectiveRole } from '@/middleware/authorize';

export interface Room {
    id: string;
    hostId: string;
    participants: Map<string, { id: string; socketId: string; name: string }>;
    createdAt: Date;
    isActive: boolean;
}

const ROOM_TTL_MS = 2 * 60 * 60 * 1000; // 2h
const MAX_ACTIVE_ROOMS = 2000;
/** How long an ended call's room id stays refused: longer than anyone would keep using a link. */
const ENDED_ROOM_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** What start and join answer for a room whose call was ended for everyone. */
export const CALL_ENDED_ERROR = 'Call has ended';
/** Who may end a call for everyone: staff, by the account they signed in with. A farmer can only leave. */
const CALL_ENDING_ROLES: ReadonlySet<string> = new Set(['extension_officer', 'regional_manager', 'admin']);
const MAX_PARTICIPANTS_PER_ROOM = 4;

/** Signalling between two people in a call: `to` names the one it is for. */
interface Addressed {
    roomId: string;
    from: string;
    to?: string;
}

export interface CallOffer extends Addressed {
    offer: Record<string, unknown>;
}

export interface CallAnswer extends Addressed {
    answer: Record<string, unknown>;
}

export interface IceCandidate extends Addressed {
    candidate: Record<string, unknown>;
}

export interface VideoConsultation {
    id: string;
    farmerId: string;
    extensionOfficerId: string;
    scheduledTime: Date;
    status: 'pending' | 'active' | 'completed' | 'cancelled';
    roomId: string;
}

function dbToRoom(dbRoom: any): Room {
    const participantsMap = new Map<string, { id: string; socketId: string; name: string }>();
    const list = Array.isArray(dbRoom.participants) ? dbRoom.participants : [];
    for (const p of list) {
        participantsMap.set(p.id, p);
    }
    return {
        id: dbRoom.id,
        hostId: dbRoom.hostId,
        participants: participantsMap,
        createdAt: dbRoom.createdAt,
        isActive: dbRoom.isActive,
    };
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function isValidUuid(id?: string | null): boolean {
    return typeof id === 'string' && UUID_REGEX.test(id);
}

class WebRTCService {
    private io: Server | null = null;
    private userSockets: Map<string, string> = new Map(); // userId -> socketId
    private activeRooms: Map<string, Room> = new Map(); // roomId -> Room
    /** Room ids whose call was ended for everyone, with when: never revived under the same id. */
    private endedRooms: Map<string, number> = new Map();

    /**
     * Mark a room's call as ended, in memory at once and in the shared cache for other instances,
     * so a link already sent cannot open a new, empty call under the same id.
     */
    /** Records the end on this server at once, before anything is awaited; the shared cache follows. */
    private async markEnded(roomId: string): Promise<void> {
        this.endedRooms.set(roomId, Date.now());
        try {
            const { getCache } = await import('./cacheService');
            const c = getCache();
            if (c) await c.setEx(`webrtc:ended:${roomId}`, Math.ceil(ENDED_ROOM_TTL_MS / 1000), '1');
        } catch (e) { logger.debug(`Ended room ${roomId} cache write skipped:`, e); }
    }

    private async isEnded(roomId: string): Promise<boolean> {
        const endedAt = this.endedRooms.get(roomId);
        if (endedAt !== undefined && Date.now() - endedAt < ENDED_ROOM_TTL_MS) return true;
        try {
            const { getCache } = await import('./cacheService');
            const c = getCache();
            if (c) return Boolean(await c.get(`webrtc:ended:${roomId}`));
        } catch (e) { logger.debug(`Ended room ${roomId} cache read skipped:`, e); }
        return false;
    }

    private async cacheRoom(room: Room): Promise<void> {
        try {
            const { getCache } = await import('./cacheService');
            const c = getCache();
            if (!c) return;
            const payload = JSON.stringify({
                id: room.id, hostId: room.hostId, participants: Array.from(room.participants.values()),
                createdAt: room.createdAt.toISOString(), isActive: room.isActive
            });
            await c.setEx(`webrtc:room:${room.id}`, Math.ceil(ROOM_TTL_MS / 1000), payload);
        } catch (e) { logger.debug(`Room ${room.id} cache write skipped:`, e); }
    }

    private async fetchRoomFromCache(roomId: string): Promise<Room | null> {
        try {
            const { getCache } = await import('./cacheService');
            const c = getCache();
            if (!c) return null;
            const raw = await c.get(`webrtc:room:${roomId}`);
            if (!raw) return null;
            const parsed = JSON.parse(raw) as { id: string; hostId: string; participants: { id: string; socketId: string; name: string }[]; createdAt: string; isActive: boolean };
            const map = new Map<string, { id: string; socketId: string; name: string }>();
            for (const p of parsed.participants) map.set(p.id, p);
            return { id: parsed.id, hostId: parsed.hostId, participants: map, createdAt: new Date(parsed.createdAt), isActive: parsed.isActive };
        } catch { return null; }
    }

    private async delRoomCache(roomId: string): Promise<void> {
        try {
            const { getCache } = await import('./cacheService');
            const c = getCache();
            if (c) await c.del(`webrtc:room:${roomId}`);
        } catch (e) { logger.debug(`Room ${roomId} cache delete skipped:`, e); }
    }

    private async syncConsultationStatus(roomId: string, status: VideoConsultation['status']): Promise<void> {
        if (!isValidUuid(roomId)) return;
        try {
            const prisma = getPrisma();
            const consult = await prisma.videoConsultation.findFirst({ where: { roomId } });
            if (consult) {
                await prisma.videoConsultation.update({ where: { id: consult.id }, data: { status } });
                logger.info(`Consultation ${consult.id} for room ${roomId} → ${status}`);
            }
        } catch (e) { logger.warn(`Consultation status sync failed for ${roomId}:`, e); }
    }

    initialize(io: Server) {
        this.io = io;
        this.setupSocketHandlers();
        // Periodic reap of stale in-memory rooms (prevents leak on multi-instance without Redis)
        setInterval(() => {
            const now = Date.now();
            for (const [id, r] of this.activeRooms.entries()) {
                if (!r.isActive && now - r.createdAt.getTime() > 10_000) {
                    this.activeRooms.delete(id);
                    void this.delRoomCache(id);
                } else if (now - r.createdAt.getTime() > ROOM_TTL_MS) {
                    r.isActive = false;
                    if (r.participants.size === 0) {
                        this.activeRooms.delete(id);
                        void this.delRoomCache(id);
                    } else void this.cacheRoom(r);
                }
            }
            for (const [id, endedAt] of this.endedRooms.entries()) {
                if (now - endedAt > ENDED_ROOM_TTL_MS) this.endedRooms.delete(id);
            }
            if (this.activeRooms.size > MAX_ACTIVE_ROOMS) {
                const sorted = [...this.activeRooms.entries()].sort((a, b) => a[1].createdAt.getTime() - b[1].createdAt.getTime());
                const drop = this.activeRooms.size - MAX_ACTIVE_ROOMS;
                for (let i = 0; i < drop; i++) {
                    const rid = sorted[i][0];
                    this.activeRooms.delete(rid);
                    void this.delRoomCache(rid);
                }
            }
        }, 60_000).unref?.();
        logger.info('WebRTC service initialized with Redis-hybrid Signaling & DB Persistence');
    }

    private setupConnectionHandlers(socket: Socket) {
        socket.on('register', (userId: string) => {
            if (userId) {
                this.userSockets.set(userId, socket.id);
                socket.data.userId = userId;
                logger.info(`User ${userId} registered with socket ${socket.id}`);
            }
        });

        socket.on('disconnect', async () => {
            const userId = socket.data.userId;
            if (userId) {
                this.userSockets.delete(userId);
                // Leave the rooms this socket is still the participant's connection in. After a
                // reconnect the participant rejoins on a new socket before the server may notice the
                // old one is gone; that late disconnect must not take them out of the call again.
                for (const [roomId, room] of this.activeRooms.entries()) {
                    if (room.participants.get(userId)?.socketId === socket.id) {
                        await this.handleLeaveRoom(roomId, userId, socket);
                    }
                }
            }
            logger.info(`Client disconnected: ${socket.id}`);
        });
    }    private setupRoomHandlers(socket: Socket) {
        socket.on('create-room', async (data: { userId: string; userName: string; roomId?: string }, callback: (response: Record<string, unknown>) => void) => {
            const requestedId = typeof data.roomId === 'string' ? data.roomId.trim() : '';
            const roomId = requestedId && /^[a-zA-Z0-9_-]{3,64}$/.test(requestedId) ? requestedId : uuidv4();
            if (await this.isEnded(roomId)) {
                this.respond(callback, { success: false, error: CALL_ENDED_ERROR });
                return;
            }
            const participantId = data.userId || uuidv4();
            const participantName = data.userName || 'Extension Officer';
            const participant = { id: participantId, socketId: socket.id, name: participantName };

            const resolved = this.resolveOrCreateRoom(roomId, participantId, participant);
            if (!resolved.ok) {
                this.respond(callback, { success: false, error: resolved.error });
                return;
            }
            const room = resolved.room;

            socket.join(roomId);
            void this.cacheRoom(room);
            void this.syncConsultationStatus(roomId, 'active');
            logger.info(`WebRTC room ${roomId} ready in memory (host: ${participantId})`);
            // A farmer who opened the link before the officer started is already in the room: tell
            // them the officer is here, so their side sends the offer and the call connects. Sent even
            // when this server has no one listed (it may have dropped the room, say after a long
            // call, while the farmer is still connected); an empty room hears nothing.
            socket.to(roomId).emit('user-joined', { userId: participantId, userName: participantName });

            // Safe DB persistence (if valid UUID and user exists in DB)
            await this.persistRoomToDb(roomId, participantId, participant);

            // The roster as it is now: anyone who joined while the room was being saved is included.
            const others = Array.from(room.participants.values()).filter(p => p.id !== participantId);
            if (typeof callback === 'function') {
                callback({ roomId, success: true, participants: others });
            }
        });

        socket.on('join-room', async (data: { roomId: string; userId: string; userName: string }, callback: (response: Record<string, unknown>) => void) => {
            if (!data || typeof data.roomId !== 'string') {
                this.respond(callback, { success: false, error: 'Invalid room ID' });
                return;
            }
            const roomId = data.roomId.trim();
            if (!/^[a-zA-Z0-9_-]{3,64}$/.test(roomId)) {
                this.respond(callback, { success: false, error: 'Invalid room ID format' });
                return;
            }
            if (await this.isEnded(roomId)) {
                this.respond(callback, { success: false, error: CALL_ENDED_ERROR });
                return;
            }
            const participantId = data.userId || uuidv4();
            const participantName = data.userName || 'Farmer / Guest';
            const participant = { id: participantId, socketId: socket.id, name: participantName };

            let room = await this.resolveJoinableRoom(roomId);

            if (!room && this.activeRooms.size >= MAX_ACTIVE_ROOMS && !this.activeRooms.has(roomId)) {
                this.respond(callback, { success: false, error: 'Server at capacity, try again shortly.' });
                return;
            }
            // Create on-demand if not already existing so join link always succeeds
            if (!room) {
                room = this.createOnDemandRoom(roomId, participantId);
            }

            if (this.isRoomFull(room, participantId)) {
                this.respond(callback, { success: false, error: 'Room is full (max 4 participants).' });
                return;
            }
            room.isActive = true;
            room.participants.set(participantId, participant);

            socket.join(roomId);
            void this.cacheRoom(room);
            void this.syncConsultationStatus(roomId, 'active');

            // Notify existing room members of new joiner
            socket.to(roomId).emit('user-joined', {
                userId: participantId,
                userName: participantName,
            });

            const participantsList = Array.from(room.participants.values());
            logger.info(`User ${participantName} (${participantId}) joined WebRTC room ${roomId}`);

            // Safe DB update if room is in DB
            await this.updateRoomParticipantsInDb(roomId, participantsList);

            if (typeof callback === 'function') {
                callback({ success: true, participants: participantsList });
            }
        });

        socket.on('leave-room', async (data: { roomId: string; userId: string }) => {
            if (!data || typeof data.roomId !== 'string') return;
            await this.handleLeaveRoom(data.roomId.trim(), data.userId, socket);
        });
    }

    private respond(callback: ((response: Record<string, unknown>) => void) | undefined, response: Record<string, unknown>): void {
        if (typeof callback === 'function') callback(response);
    }

    private isRoomFull(room: Room, participantId: string): boolean {
        return room.participants.size >= MAX_PARTICIPANTS_PER_ROOM && !room.participants.has(participantId);
    }

    /** In-memory room registration: get-or-create with capacity guards. Always works, DB is best-effort. */
    private resolveOrCreateRoom(
        roomId: string,
        participantId: string,
        participant: { id: string; socketId: string; name: string }
    ): { ok: true; room: Room } | { ok: false; error: string } {
        if (this.activeRooms.size >= MAX_ACTIVE_ROOMS && !this.activeRooms.has(roomId)) {
            return { ok: false, error: 'Server at capacity, try again shortly.' };
        }
        let room = this.activeRooms.get(roomId);
        if (!room) {
            const participantsMap = new Map<string, { id: string; socketId: string; name: string }>();
            participantsMap.set(participantId, participant);
            room = {
                id: roomId,
                hostId: participantId,
                participants: participantsMap,
                createdAt: new Date(),
                isActive: true,
            };
            this.activeRooms.set(roomId, room);
            return { ok: true, room };
        }
        if (this.isRoomFull(room, participantId)) {
            return { ok: false, error: 'Room is full (max 4 participants).' };
        }
        room.isActive = true;
        room.participants.set(participantId, participant);
        return { ok: true, room };
    }

    /** Best-effort DB persistence for a newly created room; skips silently for non-UUID rooms. */
    private async persistRoomToDb(roomId: string, participantId: string, participant: { id: string; socketId: string; name: string }): Promise<void> {
        if (!isValidUuid(roomId) || !isValidUuid(participantId)) return;
        try {
            const prisma = getPrisma();
            const hostUser = await prisma.user.findUnique({ where: { id: participantId } });
            if (!hostUser) return;
            await prisma.webRTCRoom.upsert({
                where: { id: roomId },
                create: {
                    id: roomId,
                    hostId: participantId,
                    participants: [participant] as any,
                    isActive: true,
                },
                update: {
                    hostId: participantId,
                    participants: [participant] as any,
                    isActive: true,
                },
            });
        } catch (dbError) {
            logger.warn(`WebRTC room ${roomId} DB sync skipped:`, dbError);
        }
    }

    /** Resolve a room from memory, then cache, then DB (in that order). */
    private async resolveJoinableRoom(roomId: string): Promise<Room | undefined> {
        const memoryRoom = this.activeRooms.get(roomId);
        if (memoryRoom) return memoryRoom;

        const cached = await this.fetchRoomFromCache(roomId);
        if (cached) {
            this.activeRooms.set(roomId, cached);
            return cached;
        }

        if (!isValidUuid(roomId)) return undefined;
        try {
            const prisma = getPrisma();
            const dbRoom = await prisma.webRTCRoom.findUnique({ where: { id: roomId } });
            if (dbRoom && dbRoom.isActive) {
                const room = dbToRoom(dbRoom);
                this.activeRooms.set(roomId, room);
                void this.cacheRoom(room);
                return room;
            }
        } catch (err) {
            logger.warn(`WebRTC DB room lookup error:`, err);
        }
        return undefined;
    }

    /** Create a bare room in memory so join links always succeed. */
    private createOnDemandRoom(roomId: string, hostId: string): Room {
        const participantsMap = new Map<string, { id: string; socketId: string; name: string }>();
        const room: Room = {
            id: roomId,
            hostId,
            participants: participantsMap,
            createdAt: new Date(),
            isActive: true,
        };
        this.activeRooms.set(roomId, room);
        return room;
    }

    /** Best-effort DB participant-list update for joined rooms. */
    private async updateRoomParticipantsInDb(roomId: string, participantsList: { id: string; socketId: string; name: string }[]): Promise<void> {
        if (!isValidUuid(roomId)) return;
        try {
            const prisma = getPrisma();
            await prisma.webRTCRoom.update({
                where: { id: roomId },
                data: { participants: participantsList as any }
            });
        } catch (dbErr) {
            logger.warn(`WebRTC join room ${roomId} DB sync skipped:`, dbErr);
        }
    }

    /**
     * Sends signalling to the person it names, by their connection, when this server knows it; else
     * to the room, still naming them, so everyone else's app ignores it.
     */
    private relay(socket: Socket, data: Addressed, event: string, payload: Record<string, unknown>): void {
        // Only someone in the call may signal into it, as with frame notices and ending.
        if (!socket.rooms.has(data.roomId)) return;
        const to = typeof data.to === 'string' ? data.to : undefined;
        const target = to ? this.activeRooms.get(data.roomId)?.participants.get(to)?.socketId : undefined;
        socket.to(target ?? data.roomId).emit(event, { ...payload, from: data.from, ...(to ? { to } : {}) });
    }

    private setupSignalingHandlers(socket: Socket) {
        socket.on('offer', (data: CallOffer) => {
            if (!data?.roomId || !data?.offer) return;
            this.relay(socket, data, 'offer', { offer: data.offer });
        });

        socket.on('answer', (data: CallAnswer) => {
            if (!data?.roomId || !data?.answer) return;
            this.relay(socket, data, 'answer', { answer: data.answer });
        });

        socket.on('ice-candidate', (data: IceCandidate) => {
            if (!data?.roomId || !data?.candidate) return;
            this.relay(socket, data, 'ice-candidate', { candidate: data.candidate });
        });
    }

    private setupCallControlHandlers(socket: Socket) {
        socket.on('toggle-audio', (data: { roomId: string; userId: string; enabled: boolean }) => {
            if (!data?.roomId || typeof data.roomId !== 'string') return;
            socket.to(data.roomId).emit('audio-toggled', { userId: data.userId, enabled: data.enabled });
        });

        socket.on('toggle-video', (data: { roomId: string; userId: string; enabled: boolean }) => {
            if (!data?.roomId || typeof data.roomId !== 'string') return;
            socket.to(data.roomId).emit('video-toggled', { userId: data.userId, enabled: data.enabled });
        });

        // A participant took a still of the call to check a plant: everyone else in the room is told,
        // under the name the server has for the sender (not one the sender could make up).
        socket.on('frame-captured', async (data: { roomId: string }) => {
            if (!data?.roomId || typeof data.roomId !== 'string' || !socket.rooms.has(data.roomId)) return;
            const room = await this.getRoom(data.roomId);
            const sender = room ? Array.from(room.participants.values()).find(p => p.socketId === socket.id) : undefined;
            socket.to(data.roomId).emit('frame-captured', { userName: sender?.name ?? '', at: new Date().toISOString() });
        });

        // Answered once the call is ended and everyone is told, so the caller can disconnect only then:
        // socket.io ignores a message whose socket disconnected before its handler ran.
        socket.on('end-call', async (data: { roomId: string; userId: string }, callback?: (response: Record<string, unknown>) => void) => {
            const roomId = typeof data?.roomId === 'string' ? data.roomId.trim() : '';
            // Ending is permanent, so only staff in the call may end it, going by the signed-in account
            // (set by the socket's authentication), never by the id the message carries.
            const role: unknown = effectiveRole(socket.data?.user?.role);
            if (!roomId || !socket.rooms.has(roomId) || typeof role !== 'string' || !CALL_ENDING_ROLES.has(role)) {
                this.respond(callback, { success: false });
                return;
            }
            // Ended here at once; the shared cache write can wait on Redis, so everyone is told first.
            const recorded = this.markEnded(roomId);
            const room = this.activeRooms.get(roomId);
            if (room) {
                room.isActive = false;
                room.participants.clear();
                void this.cacheRoom(room);
            }
            void this.delRoomCache(roomId);
            void this.syncConsultationStatus(roomId, 'completed');
            this.io?.to(roomId).emit('call-ended', { userId: data.userId });
            logger.info(`Call ended in room ${roomId} by ${data.userId}`);
            this.respond(callback, { success: true });
            await recorded;

            if (isValidUuid(roomId)) {
                try {
                    await getPrisma().webRTCRoom.update({ where: { id: roomId }, data: { isActive: false } });
                } catch (dbError) {
                    logger.warn(`WebRTC room ${roomId} end not saved:`, dbError);
                }
            }
        });
    }

    private setupSocketHandlers() {
        if (!this.io) return;

        this.io.on('connection', (socket: Socket) => {
            logger.info(`Client connected to WebRTC signaling: ${socket.id}`);

            this.setupConnectionHandlers(socket);
            this.setupRoomHandlers(socket);
            this.setupSignalingHandlers(socket);
            this.setupCallControlHandlers(socket);
        });
    }

    private async handleLeaveRoom(roomId: string, userId: string, socket: Socket) {
        const room = this.activeRooms.get(roomId) ?? await this.fetchRoomFromCache(roomId);
        if (room) {
            room.participants.delete(userId);
            if (room.participants.size === 0) {
                room.isActive = false;
                this.activeRooms.set(roomId, room);
                await this.cacheRoom(room);
                void this.syncConsultationStatus(roomId, 'completed');
            } else {
                this.activeRooms.set(roomId, room);
                await this.cacheRoom(room);
            }
            if (!this.activeRooms.has(roomId)) this.activeRooms.set(roomId, room);
        }

        socket.leave(roomId);
        socket.to(roomId).emit('user-left', { userId });

        if (isValidUuid(roomId)) {
            try {
                const prisma = getPrisma();
                const dbRoom = await prisma.webRTCRoom.findUnique({ where: { id: roomId } });
                if (dbRoom) {
                    const participants = (dbRoom.participants as any[]).filter(p => p.id !== userId);
                    await prisma.webRTCRoom.update({
                        where: { id: roomId },
                        data: {
                            participants,
                            isActive: participants.length > 0
                        }
                    });
                }
            } catch (error) {
                logger.warn('Failed to update DB on leave room:', error);
            }
        }

        logger.info(`User ${userId} left room ${roomId}`);
    }

    // Create a scheduled video consultation
    async createConsultation(farmerId: string, extensionOfficerId: string, scheduledTime: Date): Promise<VideoConsultation> {
        const prisma = getPrisma();
        const id = uuidv4();
        const roomId = uuidv4();

        const dbConsultation = await prisma.videoConsultation.create({
            data: {
                id,
                farmerId,
                extensionOfficerId,
                scheduledTime,
                status: 'pending',
                roomId
            }
        });

        logger.info(`Video consultation ${id} scheduled in DB for ${scheduledTime}`);
        return dbConsultation as any;
    }

    // Get consultation by ID
    async getConsultation(id: string): Promise<VideoConsultation | null> {
        const prisma = getPrisma();
        const dbConsultation = await prisma.videoConsultation.findUnique({
            where: { id }
        });
        return dbConsultation as any;
    }

    // Update consultation status
    async updateConsultationStatus(id: string, status: VideoConsultation['status']): Promise<boolean> {
        const prisma = getPrisma();
        try {
            await prisma.videoConsultation.update({
                where: { id },
                data: { status }
            });
            logger.info(`Consultation ${id} status updated in DB to ${status}`);
            return true;
        } catch (error) {
            logger.error(`Failed to update consultation status for ${id}:`, error);
            return false;
        }
    }

    // Get active rooms
    async getActiveRooms(): Promise<Room[]> {
        const prisma = getPrisma();
        try {
            const activeRooms = await prisma.webRTCRoom.findMany({
                where: { isActive: true }
            });
            return activeRooms.map(r => dbToRoom(r));
        } catch (error) {
            logger.error('Failed to get active rooms:', error);
            return [];
        }
    }

    // Get room by ID
    async getRoom(roomId: string): Promise<Room | null> {
        const prisma = getPrisma();
        try {
            const dbRoom = await prisma.webRTCRoom.findUnique({
                where: { id: roomId }
            });
            return dbRoom ? dbToRoom(dbRoom) : null;
        } catch (error) {
            logger.error(`Failed to get room ${roomId}:`, error);
            return null;
        }
    }

    // Get all consultations
    async getAllConsultations(): Promise<VideoConsultation[]> {
        const prisma = getPrisma();
        try {
            const consultations = await prisma.videoConsultation.findMany();
            return consultations as any[];
        } catch (error) {
            logger.error('Failed to get all consultations:', error);
            return [];
        }
    }

    // Get user's consultation
    async getUserConsultations(userId: string): Promise<VideoConsultation[]> {
        const prisma = getPrisma();
        try {
            const consultations = await prisma.videoConsultation.findMany({
                where: {
                    OR: [
                        { farmerId: userId },
                        { extensionOfficerId: userId }
                    ]
                }
            });
            return consultations as any[];
        } catch (error) {
            logger.error(`Failed to get consultations for user ${userId}:`, error);
            return [];
        }
    }
}

export const webrtcService = new WebRTCService();
