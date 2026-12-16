import type { Pool } from 'pg';
import { createTables } from '@/services/db/schema';
import { logger } from '@/utils/logger';

jest.mock('@/utils/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn() } }));

const query = jest.fn();
const pool = { query } as unknown as Pool;
const ready = { missing_tables: [], routine_exists: true, vector_installed: true };

describe('migration-owned database startup readiness', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    query.mockReset();
  });

  it('uses a single read-only catalog query rather than provisioning schema or data', async () => {
    query.mockResolvedValueOnce({ rows: [ready] });
    await expect(createTables(pool)).resolves.toBeUndefined();
    expect(query).toHaveBeenCalledTimes(1);
    const [sql, params] = query.mock.calls[0];
    expect(sql.trim()).toMatch(/^SELECT\b/);
    expect(sql).not.toMatch(/\b(?:INSERT|UPDATE|DELETE|ALTER|DROP|CREATE)\b/i);
    expect(params[0]).toEqual(expect.arrayContaining(['users', 'farmers', 'tenants', 'tenant_memberships', 'messaging_inbound_events', 'farmer_tenant_backfill']));
  });

  it('rejects missing migration-owned tables without attempting repairs', async () => {
    query.mockResolvedValueOnce({ rows: [{ ...ready, missing_tables: ['tenant_memberships'] }] });
    await expect(createTables(pool)).rejects.toThrow('Required migration-owned tables missing: tenant_memberships');
    expect(query).toHaveBeenCalledTimes(1);
  });

  it('rejects a missing migration-owned routine', async () => {
    query.mockResolvedValueOnce({ rows: [{ ...ready, routine_exists: false }] });
    await expect(createTables(pool)).rejects.toThrow('cosine similarity routine missing');
    expect(query).toHaveBeenCalledTimes(1);
  });

  it('warns when optional vector provisioning has not been performed', async () => {
    query.mockResolvedValueOnce({ rows: [{ ...ready, vector_installed: false }] });
    await expect(createTables(pool)).resolves.toBeUndefined();
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('pgvector is not installed'));
    expect(query).toHaveBeenCalledTimes(1);
  });

  it('propagates operational catalog failures without falling back to writes', async () => {
    query.mockRejectedValueOnce(new Error('database unavailable'));
    await expect(createTables(pool)).rejects.toThrow('database unavailable');
    expect(query).toHaveBeenCalledTimes(1);
  });

  it('rejects an absent readiness result', async () => {
    query.mockResolvedValueOnce({ rows: [] });
    await expect(createTables(pool)).rejects.toThrow('returned no result');
  });
});
