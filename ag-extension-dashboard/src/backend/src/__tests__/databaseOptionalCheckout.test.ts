import type { Pool, PoolClient } from 'pg';
import { query } from '@/services/db/query';
import { getPool } from '@/services/db/pool';

jest.mock('@/services/db/pool', () => ({ getPool: jest.fn() }));
jest.mock('@/utils/logger', () => ({ logger: { debug: jest.fn(), warn: jest.fn() } }));

const options = { statementTimeoutMs: 1000, acquireTimeoutMs: 350 };
const mockPool = jest.mocked(getPool);

describe('bounded optional database checkout', () => {
  const connect = jest.fn();
  const client = { query: jest.fn(), release: jest.fn() };
  const pool = { connect, waitingCount: 0, idleCount: 1, totalCount: 1, options: { max: 20 } };
  beforeEach(() => {
    jest.resetAllMocks();
    jest.useFakeTimers();
    Object.assign(pool, { waitingCount: 0, idleCount: 1, totalCount: 1 });
    mockPool.mockReturnValue(pool as unknown as Pool);
    client.query.mockResolvedValue({ rows: [], rowCount: 0 });
  });
  afterEach(() => jest.useRealTimers());

  it('rejects saturated pools without adding a waiter', async () => {
    Object.assign(pool, { idleCount: 0, totalCount: 20 });
    await expect(query('SELECT 1', [], options)).rejects.toThrow('pool busy');
    expect(connect).not.toHaveBeenCalled();
  });

  it('releases late connections without running SQL', async () => {
    let deliver!: (c: PoolClient) => void;
    connect.mockReturnValue(new Promise<PoolClient>(resolve => { deliver = resolve; }));
    const rejected = expect(query('SELECT 1', [], options)).rejects.toThrow('acquisition deadline');
    await jest.advanceTimersByTimeAsync(350);
    await rejected;
    deliver(client as unknown as PoolClient);
    await jest.advanceTimersByTimeAsync(0);
    expect(client.release).toHaveBeenCalledTimes(1);
    expect(client.query).not.toHaveBeenCalled();
  });

  it('runs the bounded statement within a transaction and releases the client', async () => {
    connect.mockResolvedValue(client);
    await expect(query('SELECT 1', [], options)).resolves.toEqual({ rows: [], rowCount: 0 });
    expect(client.query.mock.calls).toEqual([
      ['BEGIN'], ["SELECT set_config('statement_timeout', $1, true)", ['1000']],
      ['SELECT 1', []], ['COMMIT'],
    ]);
    expect(client.release).toHaveBeenCalledTimes(1);
  });

  it('does not accumulate timed-out checkout requests', async () => {
    const deliveries: ((c: PoolClient) => void)[] = [];
    connect.mockImplementation(() => new Promise<PoolClient>(resolve => { deliveries.push(resolve); }));
    const requests = Array.from({ length: 8 }, () => expect(query('SELECT 1', [], options)).rejects.toThrow('acquisition deadline'));
    await jest.advanceTimersByTimeAsync(350);
    await Promise.all(requests);
    await expect(query('SELECT 1', [], options)).rejects.toThrow('pool busy');
    expect(connect).toHaveBeenCalledTimes(8);
    deliveries.forEach(deliver => deliver(client as unknown as PoolClient));
    await jest.advanceTimersByTimeAsync(0);
    expect(client.release).toHaveBeenCalledTimes(8);
    connect.mockResolvedValue(client);
    await expect(query('SELECT 1', [], options)).resolves.toEqual({ rows: [], rowCount: 0 });
  });
});
