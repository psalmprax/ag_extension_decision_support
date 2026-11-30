jest.mock('../services/usageService', () => ({
    usageService: {
        checkLimit: jest.fn().mockResolvedValue({ allowed: true, current: 0, limit: 10 }),
        incrementUsage: jest.fn().mockResolvedValue(undefined),
    },
}));

import { EventEmitter } from 'events';
import type { NextFunction, Response } from 'express';
import { usageService } from '../services/usageService';
import { checkUsageLimit } from '../middleware/usageMiddleware';
import type { AuthRequest } from '../middleware/authorize';

function respond(statusCode: number, locals: Record<string, unknown> = {}) {
    const res = Object.assign(new EventEmitter(), { statusCode, locals }) as unknown as Response & EventEmitter;
    return res;
}

async function run(res: Response & EventEmitter) {
    const req = { user: { userId: 'officer-1', role: 'extension_officer', email: 'o@example.org' } } as unknown as AuthRequest;
    const next: NextFunction = jest.fn();
    await checkUsageLimit('ai_vision')(req, res, next);
    expect(next).toHaveBeenCalled();
    res.emit('finish');
    await new Promise(resolve => setImmediate(resolve));
}

describe('metering a paid check', () => {
    beforeEach(() => jest.clearAllMocks());

    it('counts one use when the check answered', async () => {
        await run(respond(200));
        expect(usageService.incrementUsage).toHaveBeenCalledWith('officer-1', 'ai_vision');
    });

    it('does not charge when the route did no paid work (the AI service was down)', async () => {
        await run(respond(200, { usageNotMetered: true }));
        expect(usageService.incrementUsage).not.toHaveBeenCalled();
    });

    it('does not charge a failed request', async () => {
        await run(respond(502));
        expect(usageService.incrementUsage).not.toHaveBeenCalled();
    });
});
