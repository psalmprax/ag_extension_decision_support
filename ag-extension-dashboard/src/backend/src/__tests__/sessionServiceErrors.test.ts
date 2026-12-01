jest.mock('@/services/databaseService', () => ({ query: jest.fn() }));
jest.mock('@/utils/logger', () => ({ logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() } }));

import { query } from '@/services/databaseService';
import { getUserSessions, revokeAllOtherSessions, revokeSession } from '@/services/sessionService';

describe('session service on a database error', () => {
    beforeEach(() => jest.mocked(query).mockRejectedValue(new Error('database down')));

    // Before: [] , false and 0, which read as "no devices", "no such session" and "none signed out".
    it('raises instead of returning an empty list', async () => {
        await expect(getUserSessions('user-1', 'token')).rejects.toThrow('database down');
    });

    it('raises instead of reporting the session as missing', async () => {
        await expect(revokeSession('s1', 'user-1')).rejects.toThrow('database down');
    });

    it('raises instead of reporting no other session signed out', async () => {
        await expect(revokeAllOtherSessions('user-1', 'token')).rejects.toThrow('database down');
    });
});
