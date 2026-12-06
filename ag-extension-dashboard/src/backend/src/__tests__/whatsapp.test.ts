import request from 'supertest';
import app from '../app';
import { makeOfficerToken } from './helpers/setupMocks';

// ─── Mocks ───────────────────────────────────────────────────────────────────

jest.mock('../services/databaseService', () => ({
    initializeDatabase: jest.fn(),
    getPool: jest.fn(() => ({ query: jest.fn() })),
    query: jest.fn(),
}));

jest.mock('../services/cacheService', () => ({
    initializeDatabase: jest.fn(),
    getCache: jest.fn(() => null),
    cacheGet: jest.fn().mockResolvedValue(null),
    cacheSet: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('../utils/logger', () => ({
    logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(), crit: jest.fn() },
}));

// The authorize mock reads the current test role from this variable so tests
// can exercise role-specific scoping without re-mocking.
let testUserRole: 'admin' | 'regional_manager' | 'extension_officer' | 'farmer' = 'extension_officer';
let testUserId = 'off-1';

jest.mock('../middleware/authorize', () => ({
    authorize: () => (req: { user?: unknown; headers?: { authorization?: string } }, res: { status: (code: number) => { json: (body: unknown) => void } }, next: () => void) => {
        if (!req.headers?.authorization) {
            res.status(401).json({ success: false, error: 'Authentication required' });
            return;
        }
        req.user = { userId: testUserId, role: testUserRole, email: 'user@example.com' };
        next();
    },
    optionalAuth: (_req: unknown, _res: unknown, next: () => void) => next(),
    AuthRequest: jest.fn(),
    UserRole: ['admin', 'regional_manager', 'extension_officer', 'farmer'],
}));

import { query } from '../services/databaseService';
const mockQuery = query as jest.Mock;

// ─── Tests ───────────────────────────────────────────────────────────────────

describe('WhatsApp Route — Mapper-before-response: mapWhatsAppMessageRows + mapWhatsAppMessageRow + mapCountRows', () => {
    let officerToken: string;

    beforeAll(() => {
        officerToken = makeOfficerToken();
    });

    beforeEach(() => {
        mockQuery.mockReset();
        testUserRole = 'extension_officer';
        testUserId = 'off-1';
    });

    it('GET /messages returns camelCase WhatsAppMessageDTO from snake_case row', async () => {
        // The columns the migrations create for whatsapp_messages.
        const waRow = {
            id: 'wa-1',
            from_phone: null,
            to_phone: '+265999000111',
            farmer_id: 'farm-uuid-1',
            body: 'Hello from WhatsApp',
            direction: 'outbound',
            status: 'delivered',
            provider_id: 'SM123',
            created_at: '2024-12-15T10:00:00Z',
        };
        mockQuery.mockResolvedValueOnce({ rows: [waRow], rowCount: 1 });

        const response = await request(app)
            .get('/api/v1/whatsapp/messages')
            .set('Authorization', `Bearer ${officerToken}`);

        expect(response.status).toBe(200);
        const first = response.body.data[0];
        // snake_case → camelCase
        expect(first.id).toBe('wa-1');
        expect(first.recipientPhone).toBe('+265999000111');
        expect(first.message).toBe('Hello from WhatsApp');
        expect(first.farmerId).toBe('farm-uuid-1');
        expect(first.direction).toBe('outbound');
        expect(first.providerMessageId).toBe('SM123');
        expect(first.createdAt).toBe('2024-12-15T10:00:00Z');
        // Must NOT leak snake_case
        expect(first.to_phone).toBeUndefined();
        expect(first.created_at).toBeUndefined();
    });

    it('POST /send invokes mapWhatsAppMessageRow on the INSERT ... RETURNING row', async () => {
        // Resolve the recipient farmer through the write-scope guard: the phone
        // must match a farmer assigned to the caller officer (off-1).
        mockQuery.mockResolvedValueOnce({
            rows: [{ farmer_id: 'farm-uuid-1', assigned_officer_id: 'off-1', user_id: null, region: null, tenant_id: null, is_active: true }],
            rowCount: 1,
        });
        const insertedRow = {
            id: 'wa-new',
            from_phone: null,
            to_phone: '+265999000222',
            farmer_id: null,
            body: 'Test message',
            direction: 'outbound',
            status: 'not_configured',
            provider_id: null,
            created_at: '2024-12-15T10:00:00Z',
        };
        mockQuery.mockResolvedValueOnce({ rows: [insertedRow], rowCount: 1 });

        const response = await request(app)
            .post('/api/v1/whatsapp/send')
            .set('Authorization', `Bearer ${officerToken}`)
            .send({ to: '+265999000222', message: 'Test message' });

        expect(response.status).toBe(503);
        expect(response.body.success).toBe(false);
        expect(response.body.status).toBe('not_configured');
        // The response is the mapped row from INSERT ... RETURNING
        expect(mockQuery.mock.calls[1][0]).toContain('INSERT INTO whatsapp_messages (to_phone, body, direction, status, farmer_id, tenant_id)');
        expect(response.body.data.recipientPhone).toBe('+265999000222');
        expect(response.body.data.direction).toBe('outbound');
        expect(response.body.data.status).toBe('not_configured');
        // Must NOT leak snake_case
        expect(response.body.data.to_phone).toBeUndefined();
    });

    it('GET /stats invokes mapCountRows on both COUNT queries (inbound + outbound)', async () => {
        // 1) inbound count
        mockQuery.mockResolvedValueOnce({ rows: [{ count: '42' }], rowCount: 1 });
        // 2) outbound count
        mockQuery.mockResolvedValueOnce({ rows: [{ count: '15' }], rowCount: 1 });

        const response = await request(app)
            .get('/api/v1/whatsapp/stats')
            .set('Authorization', `Bearer ${officerToken}`);

        expect(response.status).toBe(200);
        // parseInt on COUNT string → number
        expect(response.body.data.inbound).toBe(42);
        expect(response.body.data.outbound).toBe(15);
        expect(typeof response.body.data.inbound).toBe('number');
        expect(typeof response.body.data.outbound).toBe('number');
    });

    it('GET /stats scopes officers to their assigned farmers with valid SQL', async () => {
        mockQuery.mockResolvedValueOnce({ rows: [{ count: '7' }], rowCount: 1 });
        mockQuery.mockResolvedValueOnce({ rows: [{ count: '3' }], rowCount: 1 });

        const response = await request(app)
            .get('/api/v1/whatsapp/stats')
            .set('Authorization', `Bearer ${officerToken}`);

        expect(response.status).toBe(200);
        expect(mockQuery).toHaveBeenCalledTimes(2);

        // Both COUNT queries must chain the officer scope with AND (not a
        // second WHERE) and bind a single officer param shared by both $1 refs.
        expect(mockQuery.mock.calls).toHaveLength(2);
        const directions = mockQuery.mock.calls.map(([sql]) =>
            /WHERE direction = '(inbound|outbound)'/.exec(sql)?.[1]
        );
        expect(directions.sort()).toEqual(['inbound', 'outbound']);
        for (const [sql, params] of mockQuery.mock.calls) {
            expect(sql).toMatch(/WHERE direction = '(inbound|outbound)' AND \(\(/);
            expect(sql).not.toMatch(/WHERE direction = '(inbound|outbound)' WHERE/);
            expect(sql).toContain('assigned_officer_id = $1');
            expect(sql).toContain('NOT EXISTS (SELECT 1 FROM farmers demo_f');
            expect(params).toEqual(['off-1']);
        }
    });

    it('GET /messages scopes officers to their assigned farmers with valid SQL', async () => {
        mockQuery.mockResolvedValueOnce({ rows: [], rowCount: 0 });

        const response = await request(app)
            .get('/api/v1/whatsapp/messages')
            .set('Authorization', `Bearer ${officerToken}`)
            .query({ limit: '10', offset: '0' });

        expect(response.status).toBe(200);
        const [sql, params] = mockQuery.mock.calls[0];
        expect(sql).toContain('assigned_officer_id = $1');
        // officer id, then LIMIT $2 and OFFSET $3
        expect(params).toEqual(['off-1', 10, 0]);
    });

    it('GET /messages scopes regional managers to farmers in their region and organisation, by the shared rule', async () => {
        testUserRole = 'regional_manager';
        testUserId = 'mgr-1';
        // First query: region lookup for the manager; second: the scoped list.
        mockQuery.mockResolvedValueOnce({ rows: [{ region: 'Central' }], rowCount: 1 });
        mockQuery.mockResolvedValueOnce({ rows: [], rowCount: 0 });

        const response = await request(app)
            .get('/api/v1/whatsapp/messages')
            .set('Authorization', `Bearer ${officerToken}`)
            .query({ limit: '10', offset: '0' });

        expect(response.status).toBe(200);
        const [sql, params] = mockQuery.mock.calls[1];
        expect(sql).toContain('sf.region = $1');
        // A region name is not unique to one organisation.
        expect(sql).toContain('sf.tenant_id = (SELECT org_u.tenant_id FROM users org_u WHERE org_u.id = $2');
        // Scoped by region, not by officer.
        expect(sql).not.toContain('sf.assigned_officer_id = ');
        // manager region, the manager (for their organisation), then LIMIT $3 and OFFSET $4
        expect(params).toEqual(['Central', 'mgr-1', 10, 0]);
        // A message without a farmer matches on the farmer's side only: the other side is the business number.
        expect(sql).toContain("(wm.direction = 'inbound' AND wm.from_phone IN (SELECT sf.phone");
        expect(sql).toContain("(wm.direction = 'outbound' AND wm.to_phone IN (SELECT sf.phone");
        expect(sql).not.toMatch(/OR wm\.(to|from)_phone IN/);
    });

    it('GET /stats scopes regional managers to farmers in their region and organisation', async () => {
        testUserRole = 'regional_manager';
        testUserId = 'mgr-1';
        mockQuery.mockResolvedValueOnce({ rows: [{ region: 'Central' }], rowCount: 1 });
        mockQuery.mockResolvedValueOnce({ rows: [{ count: '5' }], rowCount: 1 });
        mockQuery.mockResolvedValueOnce({ rows: [{ count: '2' }], rowCount: 1 });

        const response = await request(app)
            .get('/api/v1/whatsapp/stats')
            .set('Authorization', `Bearer ${officerToken}`);

        expect(response.status).toBe(200);
        expect(response.body.data.inbound).toBe(5);
        expect(response.body.data.outbound).toBe(2);
        const [, statsParams] = mockQuery.mock.calls[1];
        expect(statsParams).toEqual(['Central', 'mgr-1']);
        for (const [sql] of mockQuery.mock.calls.slice(1, 3) as Array<[string]>) {
            expect(sql).toContain('sf.region = $1');
            expect(sql).toContain('org_u.id = $2');
        }
    });

    it('GET /stats counts nothing for a manager with no region on record, instead of every message', async () => {
        testUserRole = 'regional_manager';
        testUserId = 'mgr-2';
        mockQuery.mockResolvedValueOnce({ rows: [{ region: null }], rowCount: 1 });
        mockQuery.mockResolvedValue({ rows: [{ count: '0' }], rowCount: 1 });

        await request(app).get('/api/v1/whatsapp/stats').set('Authorization', `Bearer ${officerToken}`);

        const [sql, params] = mockQuery.mock.calls[1] as [string, unknown[]];
        // NULL matches no region, so no farmer and none of their messages.
        expect(sql).toContain('sf.region = $1');
        expect(params[0]).toBeNull();
    });

    it('GET /messages returns empty for a manager with no region set', async () => {
        testUserRole = 'regional_manager';
        testUserId = 'mgr-2';
        mockQuery.mockResolvedValueOnce({ rows: [{ region: null }], rowCount: 1 });
        mockQuery.mockResolvedValueOnce({ rows: [], rowCount: 0 });

        const response = await request(app)
            .get('/api/v1/whatsapp/messages')
            .set('Authorization', `Bearer ${officerToken}`);

        expect(response.status).toBe(200);
        // NULL matches no region, so the scoped list holds nothing.
        const [sql, params] = mockQuery.mock.calls[1] as [string, unknown[]];
        expect(sql).toContain('sf.region = $1');
        expect(params[0]).toBeNull();
    });
});

// ─── Inbound Webhook Signature Verification ─────────────────────────────────

jest.mock('../services/onboardingEngine', () => ({
    onboardingEngine: {
        processIncomingMessage: jest.fn().mockResolvedValue({ isHandled: false }),
    },
}));

// Registered farmers' messages go into their thread (see channelInbound.test.ts);
// most cases here are about people who are not registered yet.
jest.mock('../services/chat/channelInbound', () => ({
    takeRegisteredFarmerMessage: jest.fn().mockResolvedValue(false),
    claimInboundEvent: jest.fn().mockResolvedValue(true),
}));

// No sender here is an officer (officers' WhatsApp commands: officerWhatsApp.test.ts).
jest.mock('../services/sms/officerSmsAccess', () => ({ findStaffByPhone: jest.fn().mockResolvedValue(null) }));

jest.mock('../services/whatsappService', () => ({
    whatsappService: {
        sendMessage: jest.fn().mockResolvedValue({ success: true }),
        isConfigured: jest.fn(() => false),
    },
}));

import crypto from 'crypto';
import { onboardingEngine } from '../services/onboardingEngine';
import { whatsappService } from '../services/whatsappService';
import { verifyInboundWebhookSignature } from '../middleware/webhookSignature';

describe('POST /inbound — provider signature verification', () => {
    const ORIGINAL_ENV = { ...process.env };

    afterAll(() => {
        process.env = { ...ORIGINAL_ENV };
    });

    afterEach(() => {
        delete process.env.META_APP_SECRET;
        delete process.env.TWILIO_AUTH_TOKEN;
        delete process.env.ALLOW_UNSIGNED_WEBHOOKS_FOR_LOCAL_DEV;
        process.env.NODE_ENV = ORIGINAL_ENV.NODE_ENV;
    });

    const signedPayload = (secret: string, payload: string): string =>
        `sha256=${crypto.createHmac('sha256', secret).update(Buffer.from(payload, 'utf8')).digest('hex')}`;

    it('rejects unsigned requests by default even in dev (fail-closed)', async () => {
        const response = await request(app)
            .post('/api/v1/whatsapp/inbound')
            .set('Content-Type', 'application/json')
            .send(JSON.stringify({ from: '+265999000333', body: 'Hello', messageId: 'm-dev' }));

        expect(response.status).toBe(503);
        expect(response.body.success).toBe(false);
    });

    it('allows unsigned requests only with explicit local-dev opt-in', async () => {
        process.env.ALLOW_UNSIGNED_WEBHOOKS_FOR_LOCAL_DEV = 'true';
        mockQuery.mockResolvedValueOnce({ rows: [{ id: 'wa-1' }], rowCount: 1 });

        const response = await request(app)
            .post('/api/v1/whatsapp/inbound')
            .set('Content-Type', 'application/json')
            .send(JSON.stringify({ from: '+265999000333', body: 'Hello', messageId: 'm-dev' }));

        expect(response.status).toBe(202);
        expect(response.body.success).toBe(true);
    });

    it('accepts a valid Meta X-Hub-Signature-256', async () => {
        process.env.META_APP_SECRET = 'test-meta-app-secret';
        const raw = JSON.stringify({ from: '+265999000444', body: 'Hi', messageId: 'm-ok' });
        mockQuery.mockResolvedValueOnce({ rows: [{ id: 'wa-2' }], rowCount: 1 });

        const response = await request(app)
            .post('/api/v1/whatsapp/inbound')
            .set('Content-Type', 'application/json')
            .set('X-Hub-Signature-256', signedPayload(process.env.META_APP_SECRET, raw))
            .send(raw);

        expect(response.status).toBe(202);
    });

    it('rejects an invalid Meta signature with 403', async () => {
        process.env.META_APP_SECRET = 'test-meta-app-secret';
        const raw = JSON.stringify({ from: '+265999000555', body: 'Hi', messageId: 'm-bad' });
        mockQuery.mockResolvedValueOnce({ rows: [{ id: 'wa-3' }], rowCount: 1 });

        const response = await request(app)
            .post('/api/v1/whatsapp/inbound')
            .set('Content-Type', 'application/json')
            .set('X-Hub-Signature-256', signedPayload('wrong-secret', raw))
            .send(raw);

        expect(response.status).toBe(403);
    });

    it('rejects a missing signature header when META_APP_SECRET is configured', async () => {
        process.env.META_APP_SECRET = 'test-meta-app-secret';

        const response = await request(app)
            .post('/api/v1/whatsapp/inbound')
            .set('Content-Type', 'application/json')
            .send(JSON.stringify({ from: '+265999000666', body: 'Forged', messageId: 'm-none' }));

        expect(response.status).toBe(403);
    });

    it('refuses traffic with 503 in production when no provider secret is configured', async () => {
        process.env.NODE_ENV = 'production';
        delete process.env.META_APP_SECRET;
        delete process.env.TWILIO_AUTH_TOKEN;

        const response = await request(app)
            .post('/api/v1/whatsapp/inbound')
            .set('Content-Type', 'application/json')
            .send(JSON.stringify({ from: '+265999000777', body: 'Hi' }));

        expect(response.status).toBe(503);
    });
});

describe('verifyInboundWebhookSignature — Twilio provider path', () => {

    const buildReq = (form: Record<string, string>, signature?: string) => ({
        headers: signature ? { 'x-twilio-signature': signature } : {},
        protocol: 'https',
        originalUrl: '/api/v1/whatsapp/inbound',
        get: (name: string) => (name.toLowerCase() === 'host' ? 'api.gpexts.com' : undefined),
        body: { ...form },
        rawBody: Buffer.from(JSON.stringify(form), 'utf8'),
    });

    const buildRes = () => {
        const res: { status?: jest.Mock; json?: jest.Mock; statusCode?: number } = {};
        res.status = jest.fn((code: number) => {
            res.statusCode = code;
            return res;
        });
        res.json = jest.fn();
        return res;
    };

    afterEach(() => {
        delete process.env.TWILIO_AUTH_TOKEN;
        delete process.env.META_APP_SECRET;
    });

    it('accepts a correctly signed Twilio payload', () => {
        process.env.TWILIO_AUTH_TOKEN = 'test-twilio-auth-token';
        const form: Record<string, string> = { From: 'whatsapp:+265999000888', Body: 'Hello from Twilio', To: 'whatsapp:+14155238886' };
        const url = 'https://api.gpexts.com/api/v1/whatsapp/inbound';
        const sortedParams = Object.keys(form).sort().reduce((acc, key) => acc + key + form[key], '');
        const sig = crypto.createHmac('sha1', 'test-twilio-auth-token').update(Buffer.from(url + sortedParams, 'utf8')).digest('base64');

        const next = jest.fn();
        verifyInboundWebhookSignature(buildReq(form, sig) as never, buildRes() as never, next);

        expect(next).toHaveBeenCalledTimes(1);
    });

    it('rejects a forged Twilio payload with 403', () => {
        process.env.TWILIO_AUTH_TOKEN = 'test-twilio-auth-token';
        const form = { From: 'whatsapp:+265999000999', Body: 'Forged' };

        const res = buildRes();
        verifyInboundWebhookSignature(buildReq(form, 'forged-signature') as never, res as never, jest.fn());

        expect(res.status).toHaveBeenCalledWith(403);
        expect(res.json).toHaveBeenCalledWith({ success: false, error: 'Webhook signature verification failed' });
    });

    it('accepts Twilio signature behind multi-hop reverse proxy with port and missing rawBody', () => {
        process.env.TWILIO_AUTH_TOKEN = 'test-twilio-auth-token';
        const form: Record<string, string> = { From: 'whatsapp:+265999000888', Body: 'Forwarded' };
        const url = 'https://api.gpexts.com/api/v1/whatsapp/inbound';
        const sortedParams = Object.keys(form).sort().reduce((acc, key) => acc + key + form[key], '');
        const sig = crypto.createHmac('sha1', 'test-twilio-auth-token').update(Buffer.from(url + sortedParams, 'utf8')).digest('base64');

        const req = {
            headers: {
                'x-twilio-signature': sig,
                'x-forwarded-proto': 'https, http',
                'x-forwarded-host': 'api.gpexts.com:443',
            },
            protocol: 'http',
            originalUrl: '/api/v1/whatsapp/inbound',
            get: () => 'internal-backend:3000',
            body: { ...form },
            // Intentionally no rawBody (mimics standard form urlencoded without buffer)
        };

        const next = jest.fn();
        verifyInboundWebhookSignature(req as never, buildRes() as never, next);
        expect(next).toHaveBeenCalledTimes(1);
    });
});

describe('POST /inbound — voice note transcription and synthesized advisory dispatch', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        // These tests exercise downstream dispatch, not auth: use the explicit
        // local-dev unsigned opt-in required by the fail-closed webhook contract.
        process.env.ALLOW_UNSIGNED_WEBHOOKS_FOR_LOCAL_DEV = 'true';
    });

    afterEach(() => {
        delete process.env.ALLOW_UNSIGNED_WEBHOOKS_FOR_LOCAL_DEV;
    });

    it('transcribes inbound voice note when body is omitted and delivers synthesized voice advisory', async () => {
        mockQuery.mockResolvedValueOnce({ rows: [{ id: 'wa-v1' }], rowCount: 1 });
        (onboardingEngine.processIncomingMessage as jest.Mock).mockResolvedValueOnce({
            isHandled: true,
            isRegistered: false,
            responseMessage: 'Karibu mkulima!',
            farmerId: 'farm-voice-1',
        });

        const response = await request(app)
            .post('/api/v1/whatsapp/inbound')
            .set('Content-Type', 'application/json')
            .send({
                From: 'whatsapp:+265999111222',
                MediaUrl0: 'https://example.com/audio-voice-note.ogg',
                MediaContentType0: 'audio/ogg',
            });

        expect(response.status).toBe(202);
        expect(response.body.success).toBe(true);
        expect(response.body.isVoice).toBe(true);
        expect(response.body.transcription).toBeTruthy();

        expect(whatsappService.sendMessage).toHaveBeenCalledTimes(1);
        expect(whatsappService.sendMessage).toHaveBeenCalledWith(
            expect.objectContaining({
                to: '+265999111222',
                message: 'Karibu mkulima!',
                farmerId: 'farm-voice-1',
                isVoiceNote: true,
                mediaUrl: expect.stringMatching(/^data:audio\//),
            })
        );
    });

    it("takes a registered farmer's voice note into their thread, transcribed and marked as voice", async () => {
        mockQuery.mockResolvedValue({ rows: [{ id: 'wa-v2' }], rowCount: 1 });
        const { takeRegisteredFarmerMessage } = jest.requireMock('../services/chat/channelInbound');
        (takeRegisteredFarmerMessage as jest.Mock).mockResolvedValueOnce(true);

        const response = await request(app)
            .post('/api/v1/whatsapp/inbound')
            .set('Content-Type', 'application/json')
            .send({
                from: '+265999111333',
                MediaUrl0: 'https://example.com/symptom-note.ogg',
                MediaContentType0: 'audio/ogg',
            });

        expect(response.status).toBe(202);
        expect(response.body.handled).toBe(true);
        expect(response.body.isVoice).toBe(true);
        expect(takeRegisteredFarmerMessage).toHaveBeenCalledWith(expect.objectContaining({
            channel: 'whatsapp',
            identifier: '+265999111333',
            text: response.body.transcription,
            isVoice: true,
            language: expect.any(String),
        }));
        // Their officer (or the AI, on its turn) replies from the thread, spoken as well.
        expect(whatsappService.sendMessage).not.toHaveBeenCalled();
    });

    it('returns 400 when neither text nor audio is supplied', async () => {
        const response = await request(app)
            .post('/api/v1/whatsapp/inbound')
            .set('Content-Type', 'application/json')
            .send({ from: '+265999111444' });

        expect(response.status).toBe(400);
        expect(response.body.success).toBe(false);
        expect(response.body.error).toBe('from and body are required');
    });
});
