/** The upload scan summary and "scan now" on System health are for administrators only. */
import express from 'express';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { config } from '@/config';

jest.mock('@/services/databaseService', () => ({ query: jest.fn(), getPoolStats: jest.fn() }));
jest.mock('@/utils/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));
jest.mock('@/services/selfHealing', () => ({ selfHealingService: { getHealthStatus: () => new Map(), getRecoveryLog: () => [] } }));
jest.mock('@/services/uploadRescan', () => ({
    uploadScanSummary: jest.fn().mockResolvedValue({ scannerConfigured: true, awaitingScan: 4, oldestAwaitingAt: null, quarantined: 0, scanFailed: 0 }),
    rescanPendingUploads: jest.fn().mockResolvedValue({ scanned: 4, infected: 0, failed: 0, scannerUnavailable: false }),
}));

import { query } from '@/services/databaseService';
import { rescanPendingUploads } from '@/services/uploadRescan';
import systemHealthRoutes from '@/routes/systemHealth';

let counter = 0;
const tokenFor = (role: string) => {
    counter += 1;
    return jwt.sign({ userId: `user-${counter}`, email: `user-${counter}@test.dev`, role }, config.jwt.secret as string, { expiresIn: '1h' });
};

function app() {
    const server = express();
    server.use('/system/health', systemHealthRoutes);
    return server;
}

beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(query).mockImplementation((async (sql: string) => (/FROM user_sessions/.test(sql)
        ? { rows: [{ is_revoked: false, is_active: true, expires_at: '2099-01-01T00:00:00Z', is_demo: false }], rowCount: 1 }
        : { rows: [], rowCount: 0 })) as never);
});

describe('upload scans on System health', () => {
    it('shows an administrator the counts and scans the waiting uploads when asked', async () => {
        const admin = tokenFor('admin');
        const summary = await request(app()).get('/system/health/uploads').set('Authorization', `Bearer ${admin}`);
        expect(summary.body.data).toMatchObject({ awaitingScan: 4 });
        const scan = await request(app()).post('/system/health/uploads/rescan').set('Authorization', `Bearer ${admin}`);
        expect(scan.body.data).toEqual({ scanned: 4, infected: 0, failed: 0, scannerUnavailable: false });
    });

    it('refuses everyone else', async () => {
        const officer = tokenFor('extension_officer');
        expect((await request(app()).get('/system/health/uploads').set('Authorization', `Bearer ${officer}`)).status).toBe(403);
        expect((await request(app()).post('/system/health/uploads/rescan').set('Authorization', `Bearer ${officer}`)).status).toBe(403);
        expect(rescanPendingUploads).not.toHaveBeenCalled();
    });
});
