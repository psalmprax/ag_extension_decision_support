/** The upload scan summary and "scan now" on System health are for administrators only. */
import express from 'express';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { config } from '@/config';

jest.mock('@/services/databaseService', () => ({ query: jest.fn(), getPoolStats: jest.fn() }));
jest.mock('@/utils/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));
jest.mock('@/services/selfHealing', () => ({ selfHealingService: { getHealthStatus: () => new Map(), getRecoveryLog: () => [] } }));
jest.mock('@/services/uploadRescan', () => ({
    requeueFailedUploads: jest.fn().mockResolvedValue(2),
    uploadScanSummary: jest.fn().mockResolvedValue({ scannerConfigured: true, awaitingScan: 4, oldestAwaitingAt: null, quarantined: 0, scanFailed: 0 }),
    rescanPendingUploads: jest.fn().mockResolvedValue({ scanned: 4, infected: 0, failed: 0, scannerUnavailable: false }),
}));

import { query } from '@/services/databaseService';
import { requeueFailedUploads, rescanPendingUploads } from '@/services/uploadRescan';
import systemHealthRoutes from '@/routes/systemHealth';
import { advisoryReviewHealth,requeueAdvisoryReviewDeadLetters } from '@/services/knowledge/advisoryReviewOutbox';
jest.mock('@/services/knowledge/advisoryReviewOutbox',()=>({advisoryReviewHealth:jest.fn().mockResolvedValue({pending:4,dead_letters:2}),requeueAdvisoryReviewDeadLetters:jest.fn().mockResolvedValue(2)}));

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

    it('limits failed-scan recovery to current system administrators', async () => {
        const admin = tokenFor('admin');
        const url = '/system/health/uploads/requeue-failed';
        expect((await request(app()).post(url).set('Authorization', `Bearer ${admin}`)).status).toBe(403);
        expect(requeueFailedUploads).not.toHaveBeenCalled();
        const previous = jest.mocked(query).getMockImplementation()!;
        jest.mocked(query).mockImplementation((sql, params) => String(sql).includes('SELECT is_system_admin FROM users')
            ? Promise.resolve({ rows: [{ is_system_admin: true }], rowCount: 1 })
            : previous(sql, params));
        const result = await request(app()).post(url).set('Authorization', `Bearer ${admin}`);
        expect(result.status).toBe(200);
        expect(result.body.data).toEqual({ requeued: 2 });
        expect(requeueFailedUploads).toHaveBeenCalledTimes(1);
    });

    it('refuses everyone else', async () => {
        const officer = tokenFor('extension_officer');
        expect((await request(app()).get('/system/health/uploads').set('Authorization', `Bearer ${officer}`)).status).toBe(403);
        expect((await request(app()).post('/system/health/uploads/rescan').set('Authorization', `Bearer ${officer}`)).status).toBe(403);
        expect(rescanPendingUploads).not.toHaveBeenCalled();
    });
});

describe('advisory review operational recovery',()=>{
    it('denies tenant administrators and allows current platform administrators only',async()=>{
        const admin=tokenFor('admin');
        const base='/system/health/advisory-reviews';
        await request(app()).get(base).set('Authorization',`Bearer ${admin}`).expect(403);
        await request(app()).post(base+'/requeue-failed').set('Authorization',`Bearer ${admin}`).expect(403);
        expect(advisoryReviewHealth).not.toHaveBeenCalled();
        expect(requeueAdvisoryReviewDeadLetters).not.toHaveBeenCalled();
        const previous=jest.mocked(query).getMockImplementation()!;
        jest.mocked(query).mockImplementation((sql,params)=>String(sql).includes('SELECT is_system_admin FROM users')
            ?Promise.resolve({rows:[{is_system_admin:true}],rowCount:1}):previous(sql,params));
        const summary=await request(app()).get(base).set('Authorization',`Bearer ${admin}`).expect(200);
        expect(summary.body.data).toEqual({pending:4,dead_letters:2});
        const recovered=await request(app()).post(base+'/requeue-failed').set('Authorization',`Bearer ${admin}`).expect(200);
        expect(recovered.body.data).toEqual({requeued:2});
    });
});
