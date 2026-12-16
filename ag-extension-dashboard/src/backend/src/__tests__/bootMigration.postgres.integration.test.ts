import { Pool } from 'pg';
import { migrateOnBoot } from '@/services/db/bootMigration';

const url = process.env.DIRECT_UPLOAD_TEST_DATABASE_URL;
const LOCK = 727401;

(url ? describe : describe.skip)('boot migration real advisory lock lifecycle', () => {
  let pool: Pool;
  beforeAll(() => {
    pool = new Pool({ connectionString: url, max: 3, connectionTimeoutMillis: 5000 });
  });
  afterAll(async () => { await pool?.end(); });

  it('bounds contention, never deploys while another session owns the lock, and recovers', async () => {
    const holder = await pool.connect();
    const run = jest.fn().mockResolvedValue(undefined);
    try {
      await holder.query('SELECT pg_advisory_lock($1)', [LOCK]);
      await expect(migrateOnBoot(pool, url!, run, 200)).rejects.toMatchObject({ code: '57014' });
      expect(run).not.toHaveBeenCalled();
    } finally {
      holder.release(true);
    }
    // A new session must be able to acquire the lock once the holder is gone.
    await migrateOnBoot(pool, url!, run, 3000);
    expect(run).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledWith(url);
  }, 10000);

  it('releases the real advisory lock after migration rejection', async () => {
    const fail = jest.fn().mockRejectedValue(new Error('synthetic migration rejection'));
    await expect(migrateOnBoot(pool, url!, fail, 3000)).rejects.toThrow('synthetic migration rejection');
    const next = jest.fn().mockResolvedValue(undefined);
    await migrateOnBoot(pool, url!, next, 3000);
    expect(next).toHaveBeenCalledTimes(1);
  }, 10000);
});
