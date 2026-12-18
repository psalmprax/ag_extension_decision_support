const end = jest.fn<Promise<void>, []>();
const Pool = jest.fn(() => ({ end }));
jest.mock('pg', () => ({ Pool }));
const createTables = jest.fn<Promise<void>, [unknown]>();
jest.mock('@/services/db/schema', () => ({ createTables: (pool: unknown) => createTables(pool) }));
const logError = jest.fn();
jest.mock('@/utils/logger', () => ({ logger: { error: (...args: unknown[]) => logError(...args), info: jest.fn(), warn: jest.fn() } }));

import { checkSchemaReadiness, runSchemaReadinessCheck } from '@/scripts/checkSchemaReadiness';

describe('checkSchemaReadiness', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        end.mockResolvedValue(undefined);
    });

    it('runs the start-up readiness check on the given database with one bounded connection, then closes it', async () => {
        createTables.mockResolvedValue(undefined);
        await checkSchemaReadiness('postgresql://rehearsal@127.0.0.1:5432/migration_rehearsal');
        expect(Pool).toHaveBeenCalledWith(expect.objectContaining({
            connectionString: 'postgresql://rehearsal@127.0.0.1:5432/migration_rehearsal',
            max: 1,
            statement_timeout: 15_000,
        }));
        expect(createTables).toHaveBeenCalledWith(Pool.mock.results[0]?.value);
        expect(end).toHaveBeenCalledTimes(1);
    });

    it('closes the connection and reports the failure when the schema would stop the backend', async () => {
        createTables.mockRejectedValue(new Error('Required migration-owned tables missing: farmer_assignment_history'));
        await expect(checkSchemaReadiness('postgresql://rehearsal@127.0.0.1:5432/migration_rehearsal'))
            .rejects.toThrow('farmer_assignment_history');
        expect(end).toHaveBeenCalledTimes(1);
    });
});

describe('runSchemaReadinessCheck, the command the deploy rehearsal runs', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        end.mockResolvedValue(undefined);
    });

    it('exits 0 only when the backend would start on the database', async () => {
        createTables.mockResolvedValue(undefined);
        await expect(runSchemaReadinessCheck('postgresql://rehearsal@127.0.0.1:5432/migration_rehearsal')).resolves.toBe(0);
        expect(logError).not.toHaveBeenCalled();
    });

    it('exits 1, naming the missing tables, when the schema would stop the backend', async () => {
        createTables.mockRejectedValue(new Error('Required migration-owned tables missing: shared_answer_retention_state'));
        await expect(runSchemaReadinessCheck('postgresql://rehearsal@127.0.0.1:5432/migration_rehearsal')).resolves.toBe(1);
        expect(logError).toHaveBeenCalledWith('The schema readiness check failed', { error: 'Required migration-owned tables missing: shared_answer_retention_state' });
    });

    it('exits 1 when the database cannot be reached or no database is given', async () => {
        createTables.mockRejectedValue(new Error('connect ECONNREFUSED 127.0.0.1:5432'));
        await expect(runSchemaReadinessCheck('postgresql://rehearsal@127.0.0.1:5432/migration_rehearsal')).resolves.toBe(1);
        await expect(runSchemaReadinessCheck(undefined)).resolves.toBe(1);
        await expect(runSchemaReadinessCheck('')).resolves.toBe(1);
        expect(Pool).toHaveBeenCalledTimes(1);
    });
});
