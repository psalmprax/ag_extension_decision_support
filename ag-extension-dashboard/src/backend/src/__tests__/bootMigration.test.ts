import type { Pool } from 'pg';
import { migrateOnBoot, runBoundedMigrationCommand } from '@/services/db/bootMigration';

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

describe('real boot migration subprocess boundaries', () => {
  const limits = { timeoutMs: 2000, outputBytes: 1024 };
  const secretUrl = 'postgresql://test:private-marker@localhost/test';

  it('passes the configured database URL to a real process', async () => {
    await expect(runBoundedMigrationCommand(process.execPath, [
      '-e', 'if (!process.env.DATABASE_URL.includes("private-marker")) process.exit(1)',
    ], secretUrl, limits)).resolves.toBeUndefined();
  });

  it('terminates a process that exceeds its deadline', async () => {
    await expect(runBoundedMigrationCommand(process.execPath, [
      '-e', 'setInterval(() => {}, 1000)',
    ], secretUrl, { ...limits, timeoutMs: 250 })).rejects.toThrow('time limit exceeded');
  });

  it('terminates a process when combined diagnostic output exceeds the cap', async () => {
    await expect(runBoundedMigrationCommand(process.execPath, [
      '-e', 'process.stdout.write("x".repeat(800)); process.stderr.write("y".repeat(800)); setInterval(() => {}, 1000)',
    ], secretUrl, limits)).rejects.toThrow('output limit exceeded');
  });

  it('does not disclose diagnostic secrets on a real failure', async () => {
    try {
      await runBoundedMigrationCommand(process.execPath, [
        '-e', 'console.error(process.env.DATABASE_URL); process.exit(1)',
      ], secretUrl, limits);
      throw new Error('expected child failure');
    } catch (error) {
      expect(String(error)).toContain('nonzero exit');
      expect(String(error)).not.toContain('private-marker');
    }
  });

  it('rejects invalid limits before starting a process', async () => {
    await expect(runBoundedMigrationCommand(process.execPath, ['-e', 'process.exit(0)'], secretUrl, {
      timeoutMs: 0, outputBytes: 1024,
    })).rejects.toThrow('Invalid boot migration execution limits');
  });

  it('rejects invalid lock timeout before borrowing a session', async () => {
    connect.mockClear();
    await expect(migrateOnBoot(pool, url, run, 0)).rejects.toThrow('Invalid boot migration lock timeout');
    expect(connect).not.toHaveBeenCalled();
  });
});
