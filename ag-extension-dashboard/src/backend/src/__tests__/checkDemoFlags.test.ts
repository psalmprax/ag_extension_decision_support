// scripts/check-demo-flags.cjs runs in Real-backend E2E right after seeding; this checks how it
// turns query results into problems. Its SQL is exercised on the real seeded database there.
const { QUERIES, demoFlagProblems } = require('../../scripts/check-demo-flags.cjs');

type Rows = { rows: Array<Record<string, unknown>> };

// Stands in for bcrypt: only the hash 'public' opens with the seeds' published password.
const opensWithPublic = async (hash: string) => hash === 'public';

type Account = { email: string; password_hash: string };

function database(results: { unflaggedAccounts?: Account[]; unflaggedFarmers?: string[]; flaggedAccounts?: number; flaggedFarmers?: number }) {
  return async (sql: string): Promise<Rows> => {
    if (sql === QUERIES.unflaggedAccounts) return { rows: results.unflaggedAccounts ?? [] };
    if (sql === QUERIES.unflaggedFarmers) return { rows: (results.unflaggedFarmers ?? []).map((id) => ({ id })) };
    if (sql === QUERIES.flaggedAccounts) return { rows: [{ n: results.flaggedAccounts ?? 0 }] };
    if (sql === QUERIES.flaggedFarmers) return { rows: [{ n: results.flaggedFarmers ?? 0 }] };
    throw new Error(`unexpected query: ${sql}`);
  };
}

describe('the demo-flag check', () => {
  it('passes when every demo record is flagged and the seed made them', async () => {
    expect(await demoFlagProblems(database({ flaggedAccounts: 5, flaggedFarmers: 12 }), { minAccounts: 5, minFarmers: 12, opensWithPublic })).toEqual([]);
  });

  it('names unflagged demo accounts that still open with the public password, and unflagged demo farmers', async () => {
    const problems = await demoFlagProblems(database({
      unflaggedAccounts: [{ email: 'rm.dhaka@agridemo.com', password_hash: 'public' }],
      unflaggedFarmers: ['d1000000-0000-0000-0000-000000000001'], flaggedAccounts: 5, flaggedFarmers: 12,
    }), { minAccounts: 5, minFarmers: 12, opensWithPublic });
    expect(problems).toHaveLength(2);
    expect(problems[0]).toMatch(/rm\.dhaka@agridemo\.com/);
    expect(problems[1]).toMatch(/d1000000-0000-0000-0000-000000000001/);
  });

  it('fails on a database the seed did not fill, so it cannot pass with nothing to check', async () => {
    const problems = await demoFlagProblems(database({ flaggedAccounts: 4, flaggedFarmers: 11 }), { minAccounts: 5, minFarmers: 12, opensWithPublic });
    expect(problems.join(' ')).toMatch(/at least 5 flagged demo accounts, found 4/);
    expect(problems.join(' ')).toMatch(/at least 12 flagged demo farmers, found 11/);
  });

  it("accepts a person's own @agridemo.com account with a private password as a real account", async () => {
    const problems = await demoFlagProblems(database({
      unflaggedAccounts: [{ email: 'pa@agridemo.com', password_hash: 'private' }], flaggedAccounts: 5, flaggedFarmers: 12,
    }), { minAccounts: 5, minFarmers: 12, opensWithPublic });
    expect(problems).toEqual([]);
  });

  it("classifies farmers by the seed's evidence, not by the account's flag", () => {
    // The seed's named accounts, or still on the published password (pgcrypto); never is_demo alone.
    expect(QUERIES.unflaggedFarmers).toContain("u.email IN ('demo@agridemo.com', 'rm.lilongwe@agridemo.com'");
    expect(QUERIES.unflaggedFarmers).not.toContain('lower(u.email) IN');
    expect(QUERIES.unflaggedFarmers).toContain("crypt('password123'");
    expect(QUERIES.unflaggedFarmers).not.toContain('u.is_demo');
  });

  it('leaves the system administrator to its own flag handling', () => {
    expect(QUERIES.unflaggedAccounts).toContain("<> 'admin@agridemo.com'");
  });
});
