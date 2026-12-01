import { Router, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { config } from '@/config';
import { logger } from '@/utils/logger';
import { getUserSessions, revokeSession, revokeAllOtherSessions, isSessionValid } from '@/services/sessionService';
import { getBearerToken } from '@/middleware/authCookie';

const router = Router();

interface JWTPayload {
    userId: string;
    email: string;
    role: string;
}

/**
 * Shared auth for the session-management routes: the bearer header or the web app's httpOnly
 * sign-in cookie, the JWT signature (HS256-pinned) and the session-revocation check, matching
 * the `authorize` middleware. Hand-rolled `jwt.verify` calls here previously skipped the
 * revocation check, letting logged-out tokens list/revoke sessions; a header-only pre-check then
 * turned the web app (cookie) away from every route.
 */
async function requireSession(req: Request): Promise<{ decoded: JWTPayload; token: string } | null> {
    // Header first, then the httpOnly auth cookie — mirrors authorize().
    const token = getBearerToken(req);
    if (!token) return null;
    let decoded: JWTPayload;
    try {
        decoded = jwt.verify(token, config.jwt.secret as jwt.Secret, { algorithms: ['HS256'] }) as JWTPayload;
    } catch {
        return null;
    }
    if (!(await isSessionValid(token))) return null;
    return { decoded, token };
}

/**
 * GET /api/v1/auth/sessions
 * List active sessions for the current user.
 */
router.get('/sessions', async (req: Request, res: Response) => {
    try {
        const session = await requireSession(req);
        if (!session) {
            return res.status(401).json({ success: false, error: 'Unauthorized' });
        }
        const { decoded, token } = session;

        const sessions = await getUserSessions(decoded.userId, token);
        res.json({
            success: true,
            data: sessions,
        });
    } catch (error) {
        logger.error('Failed to fetch sessions:', error);
        res.status(500).json({ success: false, error: 'Failed to fetch sessions' });
    }
});

/**
 * DELETE /api/v1/auth/sessions/:id
 * Revoke a specific active session.
 */
router.delete('/sessions/:id', async (req: Request, res: Response) => {
    try {
        const session = await requireSession(req);
        if (!session) {
            return res.status(401).json({ success: false, error: 'Unauthorized' });
        }
        const { decoded } = session;

        const revoked = await revokeSession(req.params.id, decoded.userId);
        if (!revoked) {
            return res.status(404).json({ success: false, revoked: false, error: 'Session not found or already signed out' });
        }
        res.json({ success: true, revoked: true, message: 'Session revoked successfully' });
    } catch (error) {
        logger.error('Failed to revoke session:', error);
        res.status(500).json({ success: false, error: 'Failed to revoke session' });
    }
});

/**
 * POST /api/v1/auth/sessions/revoke-others
 * Revoke all other active sessions except the current one.
 */
router.post('/sessions/revoke-others', async (req: Request, res: Response) => {
    try {
        const session = await requireSession(req);
        if (!session) {
            return res.status(401).json({ success: false, error: 'Unauthorized' });
        }
        const { decoded, token } = session;

        const count = await revokeAllOtherSessions(decoded.userId, token);
        res.json({
            success: true,
            count,
            message: `Revoked ${count} other active session(s)`,
        });
    } catch (error) {
        logger.error('Failed to revoke other sessions:', error);
        res.status(500).json({ success: false, error: 'Failed to revoke other sessions' });
    }
});

export default router;
