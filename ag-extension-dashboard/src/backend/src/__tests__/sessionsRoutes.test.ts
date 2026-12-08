jest.mock('@/services/sessionService', () => ({
    getUserSessions: jest.fn(),
    revokeSession: jest.fn(),
    revokeAllOtherSessions: jest.fn(),
    isSessionValid: jest.fn(),
    sessionStatus: jest.fn().mockResolvedValue({ valid: true, isDemo: false }),
}));

import express from 'express';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { config } from '@/config';
import sessionsRouter from '@/routes/auth/sessions';
import { AUTH_COOKIE_NAME } from '@/middleware/authCookie';
import { getUserSessions, isSessionValid, revokeAllOtherSessions, revokeSession, type UserSessionRecord } from '@/services/sessionService';

const app = express();
app.use(cookieParser());
app.use('/api/v1/auth', sessionsRouter);

const token = jwt.sign({ userId: 'user-1', email: 'officer@example.org', role: 'extension_officer' }, config.jwt.secret as jwt.Secret, { algorithm: 'HS256' });
const signInCookie = `${AUTH_COOKIE_NAME}=${token}`;
const thisDevice: UserSessionRecord = {
    id: 's1', userId: 'user-1', ipAddress: '203.0.113.7', userAgent: 'Mozilla/5.0', device: 'Chrome on Windows', location: null,
    lastActiveAt: '2026-11-30T20:00:00Z', expiresAt: '2026-12-07T20:00:00Z', isRevoked: false, createdAt: '2026-11-30T08:00:00Z', isCurrent: true,
};

describe('signed-in devices', () => {
    beforeEach(() => {
        jest.mocked(isSessionValid).mockResolvedValue(true);
        jest.mocked(getUserSessions).mockResolvedValue([thisDevice]);
    });

    it('lists the devices for the sign-in cookie the web app uses', async () => {
        // Before: every route demanded an Authorization header, so the web app always got 401.
        const res = await request(app).get('/api/v1/auth/sessions').set('Cookie', signInCookie);
        expect(res.status).toBe(200);
        expect(res.body.data).toEqual([thisDevice]);
        expect(getUserSessions).toHaveBeenCalledWith('user-1', token);
    });

    it('still accepts a bearer token', async () => {
        const res = await request(app).get('/api/v1/auth/sessions').set('Authorization', `Bearer ${token}`);
        expect(res.status).toBe(200);
    });

    it('refuses a request without a sign-in, and a signed-out token', async () => {
        expect((await request(app).get('/api/v1/auth/sessions')).status).toBe(401);
        jest.mocked(isSessionValid).mockResolvedValue(false);
        expect((await request(app).get('/api/v1/auth/sessions').set('Cookie', signInCookie)).status).toBe(401);
    });

    it('signs out one device, or every other device, with the cookie', async () => {
        jest.mocked(revokeSession).mockResolvedValue(true);
        jest.mocked(revokeAllOtherSessions).mockResolvedValue(2);
        expect((await request(app).delete('/api/v1/auth/sessions/s2').set('Cookie', signInCookie)).status).toBe(200);
        expect(revokeSession).toHaveBeenCalledWith('s2', 'user-1');
        const others = await request(app).post('/api/v1/auth/sessions/revoke-others').set('Cookie', signInCookie);
        expect(others.body.count).toBe(2);
        expect(revokeAllOtherSessions).toHaveBeenCalledWith('user-1', token);
    });

    it('answers 404 when there is no such session to sign out, not success', async () => {
        jest.mocked(revokeSession).mockResolvedValue(false);
        const res = await request(app).delete('/api/v1/auth/sessions/s9').set('Cookie', signInCookie);
        expect(res.status).toBe(404);
        expect(res.body.success).toBe(false);
    });

    it('reports a failed list as an error, never as "no other devices"', async () => {
        jest.mocked(getUserSessions).mockRejectedValue(new Error('database down'));
        const res = await request(app).get('/api/v1/auth/sessions').set('Cookie', signInCookie);
        expect(res.status).toBe(500);
        expect(res.body.data).toBeUndefined();
    });
});
