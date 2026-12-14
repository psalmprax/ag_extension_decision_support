import type { Pool } from 'pg';
import { migrateOnBoot } from '@/services/db/bootMigration';

jest.mock('@/utils/logger', () => ({ logger: { info: jest.fn() } }));

const query = jest.fn();
const release = jest.fn();
const connect = jest.fn();
const pool = { connect } as unknown as Pool;
const run = jest.fn();
const url = 'postgresql://test@localhost/test';

describe('boot migration isolation', () => {
  beforeEach(() => {
    jest.resetAllMocks();
    connect.mockResolvedValue({ query, release });
    query.mockResolvedValue({ rows: [] });
    run.mockResolvedValue(undefined);
  });

  it('sets the server timeout before acquiring the lock and deploys to the configured URL', async () => {
    await migrateOnBoot(pool, url, run);
    expect(query).toHaveBeenNthCalledWith(1, "SELECT set_config('statement_timeout', $1, false)", ['30000']);
    expect(query).toHaveBeenNthCalledWith(2, 'SELECT pg_advisory_lock($1)', [727401]);
    expect(run).toHaveBeenCalledWith(url);
    expect(release).toHaveBeenCalledWith(true);
  });

  it('does not deploy when lock acquisition fails', async () => {
    query.mockResolvedValueOnce({ rows: [] }).mockRejectedValueOnce(new Error('lock timeout'));
    await expect(migrateOnBoot(pool, url, run)).rejects.toThrow('lock timeout');
    expect(run).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledWith(true);
  });

  it('discards the session even when migration fails', async () => {
    run.mockRejectedValueOnce(new Error('migration failure'));
    await expect(migrateOnBoot(pool, url, run)).rejects.toThrow('migration failure');
    expect(release).toHaveBeenCalledWith(true);
  });

  it('does not deploy if a dedicated session cannot be obtained', async () => {
    connect.mockRejectedValueOnce(new Error('connection failed'));
    await expect(migrateOnBoot(pool, url, run)).rejects.toThrow('connection failed');
    expect(run).not.toHaveBeenCalled();
    expect(release).not.toHaveBeenCalled();
  });
});
