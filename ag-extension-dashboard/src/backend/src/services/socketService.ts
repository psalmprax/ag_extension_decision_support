/* eslint-disable @typescript-eslint/no-explicit-any */
import { Server as SocketServer, Socket } from 'socket.io';
import type { IncomingMessage } from 'http';
import { logger } from '@/utils/logger';
import jwt from 'jsonwebtoken';
import { config } from '@/config';
import { AUTH_COOKIE_NAME } from '@/middleware/authCookie';
import { assertConversationAccess, messageAccessErrorDetail } from '@/services/messageAccessService';
import { tokenIsDemo } from '@/services/demoScope';

// eslint-disable-next-line @typescript-eslint/no-unused-vars
interface UserSocket {
    userId: string;
    role: string;
}

// Simple rate limiter for socket events
// Intentionally process-local: a socket.id is bound to the node that accepted the
// connection, so per-socket limits never need cross-replica visibility.
const socketRateLimits = new Map<string, { count: number, resetTime: number }>();
const RATE_LIMIT_MAX = 60; // 60 events per minute
const RATE_LIMIT_WINDOW = 60000; // 1 minute

function checkRateLimit(socketId: string): boolean {
    const now = Date.now();
    let limit = socketRateLimits.get(socketId);
    
    if (!limit || now > limit.resetTime) {
        limit = { count: 0, resetTime: now + RATE_LIMIT_WINDOW };
        socketRateLimits.set(socketId, limit);
    }
    
    limit.count++;
    return limit.count <= RATE_LIMIT_MAX;
}

/**
 * Conversations this socket was authorized to read/write during this connection.
 * Populated only by join_conversation, which verifies membership, so message and
 * typing events can never target a room the socket did not legitimately join.
 */
function allowedConversations(socket: Socket): Set<string> {
    const data = socket.data as { allowedConversations?: Set<string> };
    if (!data.allowedConversations) data.allowedConversations = new Set<string>();
    return data.allowedConversations;
}

async function authorizeConversation(socket: Socket, conversationId: string): Promise<boolean> {
    const user = socket.data.user as { userId: string; role: string; isDemo?: boolean } | undefined;
    if (!user?.userId) return false;
    try {
        await assertConversationAccess({ userId: user.userId, role: user.role, isDemo: user.isDemo }, conversationId);
        return true;
    } catch (error) {
        logger.warn(
            `Socket ${socket.id} denied conversation ${conversationId}: ${messageAccessErrorDetail(error)}`
        );
        return false;
    }
}

function setupConversationHandlers(socket: Socket, io: SocketServer) {
    socket.on('join_conversation', async (conversationId: string) => {
        if (!checkRateLimit(socket.id)) return;
        if (typeof conversationId !== 'string' || !conversationId) return;
        // Membership check: without it any authenticated socket could join (and
        // therefore read) an arbitrary conversation room.
        if (!(await authorizeConversation(socket, conversationId))) {
            socket.emit('conversation_access_denied', { conversationId });
            return;
        }
        allowedConversations(socket).add(conversationId);
        socket.join(`conversation:${conversationId}`);
        logger.info(`Socket ${socket.id} joined conversation ${conversationId}`);
    });

    socket.on('leave_conversation', (conversationId: string) => {
        if (!checkRateLimit(socket.id)) return;
        if (typeof conversationId !== 'string' || !conversationId) return;
        allowedConversations(socket).delete(conversationId);
        socket.leave(`conversation:${conversationId}`);
    });

    // Message/typing events are gated on the authorized-join set so a socket cannot
    // broadcast into, or observe typing in, a conversation it never joined.
    const isMember = (conversationId: unknown): conversationId is string =>
        typeof conversationId === 'string' && allowedConversations(socket).has(conversationId);

    socket.on('chat_message', (data: { conversationId: string; message: Record<string, unknown> }) => {
        if (!checkRateLimit(socket.id)) return;
        if (!data || !isMember(data.conversationId)) {
            logger.warn(`Socket ${socket.id} dropped chat_message for a conversation it did not join`);
            return;
        }
        io.to(`conversation:${data.conversationId}`).emit('new_message', data.message);
    });

    socket.on('typing', (data: { conversationId: string; userId: string }) => {
        if (!checkRateLimit(socket.id)) return;
        if (!data || !isMember(data.conversationId)) return;
        socket.to(`conversation:${data.conversationId}`).emit('user_typing', data.userId);
    });

    socket.on('stop_typing', (data: { conversationId: string; userId: string }) => {
        if (!checkRateLimit(socket.id)) return;
        if (!data || !isMember(data.conversationId)) return;
        socket.to(`conversation:${data.conversationId}`).emit('user_stop_typing', data.userId);
    });
}

/**
 * No client sends 'alert' or 'location_update', and both were unsafe: any admin socket could push
 * an arbitrary notification to every user of every organisation, and any socket could report any
 * officer's location to the admins. They are not handled; notifications go through the API.
 */
function setupUtilityHandlers(socket: Socket) {
    socket.on('disconnect', () => {
        socketRateLimits.delete(socket.id);
        logger.info(`Socket disconnected: ${socket.id}`);
    });
}

/** Each socket joins its own user's room only: nothing is sent to rooms by role. */
function handleUserJoinRooms(socket: Socket) {
    const user = socket.data.user;
    if (user) {
        socket.join(`user:${user.userId}`);
        logger.info(`User ${user.userId} joined as ${user.role}${user.isDemo ? ' (demo)' : ''}`);
    }
}

export function initializeSocketHandlers(io: SocketServer): void {
    // Authentication middleware
    io.use(async (socket, next) => {
        try {
            // Token sources, in order: handshake.auth.token (mobile/extension),
            // then the httpOnly ag_token cookie (SPA — the browser attaches it
            // automatically on the websocket upgrade request).
            const handshakeToken = socket.handshake.auth?.token;
            let token: string | undefined = typeof handshakeToken === 'string' ? handshakeToken : undefined;
            if (!token) {
                const cookieHeader = (socket.handshake.headers as IncomingMessage['headers']).cookie;
                if (typeof cookieHeader === 'string') {
                    const match = cookieHeader
                        .split(';')
                        .map(c => c.trim())
                        .find(c => c.startsWith(`${AUTH_COOKIE_NAME}=`));
                    if (match) token = decodeURIComponent(match.slice(AUTH_COOKIE_NAME.length + 1));
                }
            }
            
            if (!token) {
                return next(new Error('Authentication required'));
            }

            const decoded = jwt.verify(token, config.jwt.secret, { algorithms: ['HS256'] }) as Record<string, any>;
            if (!decoded.userId) {
                return next(new Error('Invalid authentication token'));
            }

            // Honor session revocation: a logged-out/killed JWT must not keep a
            // live socket after reconnect.
            const { sessionStatus } = await import('./sessionService');
            const session = await sessionStatus(token);
            if (!session.valid) {
                return next(new Error('Session has been revoked'));
            }

            socket.data.user = {
                userId: decoded.userId,
                role: decoded.role,
                // The account's demo flag, as on HTTP requests: tokens carry no demo claim.
                isDemo: tokenIsDemo(decoded) || session.isDemo,
            };
            
            next();
        } catch (_error) {
            logger.warn(`Socket authentication failed: ${socket.id}`);
            next(new Error('Invalid authentication token'));
        }
    });

    io.on('connection', (socket: Socket) => {
        logger.info(`Socket connected: ${socket.id} (user: ${socket.data.user?.userId})`);

        handleUserJoinRooms(socket);
        setupConversationHandlers(socket, io);
        setupUtilityHandlers(socket);
    });

    // Clean up expired rate limit entries every minute
    setInterval(() => {
        const now = Date.now();
        for (const [id, limit] of socketRateLimits.entries()) {
            if (now > limit.resetTime) {
                socketRateLimits.delete(id);
            }
        }
    }, 60000);
}
