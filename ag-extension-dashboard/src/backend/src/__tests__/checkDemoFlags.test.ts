// scripts/check-demo-flags.cjs runs in Real-backend E2E right after seeding; this checks how it
// turns query results into problems. Its SQL is exercised on the real seeded database there.
const { QUERIES, demoFlagProblems } = require('../../scripts/check-demo-flags.cjs');

type Rows = { rows: Array<Record<string, unknown>> };

function database(results: { unflaggedAccounts?: string[]; unflaggedFarmers?: string[]; flaggedAccounts?: number; flaggedFarmers?: number }) {
  return async (sql: string): Promise<Rows> => {
    if (sql === QUERIES.unflaggedAccounts) return { rows: (results.unflaggedAccounts ?? []).map((email) => ({ email })) };
    if (sql === QUERIES.unflaggedFarmers) return { rows: (results.unflaggedFarmers ?? []).map((id) => ({ id })) };
    if (sql === QUERIES.flaggedAccounts) return { rows: [{ n: results.flaggedAccounts ?? 0 }] };
    if (sql === QUERIES.flaggedFarmers) return { rows: [{ n: results.flaggedFarmers ?? 0 }] };
    throw new Error(`unexpected query: ${sql}`);
  };
}

describe('the demo-flag check', () => {
  it('passes when every demo record is flagged and the seed made them', async () => {
    expect(await demoFlagProblems(database({ flaggedAccounts: 5, flaggedFarmers: 12 }), { minAccounts: 5, minFarmers: 12 })).toEqual([]);
  });

  it('names unflagged demo accounts and farmers', async () => {
    const problems = await demoFlagProblems(database({
      unflaggedAccounts: ['rm.dhaka@agridemo.com'], unflaggedFarmers: ['d1000000-0000-0000-0000-000000000001'], flaggedAccounts: 5, flaggedFarmers: 12,
    }), { minAccounts: 5, minFarmers: 12 });
    expect(problems).toHaveLength(2);
    expect(problems[0]).toMatch(/rm\.dhaka@agridemo\.com/);
    expect(problems[1]).toMatch(/d1000000-0000-0000-0000-000000000001/);
  });

  it('fails on a database the seed did not fill, so it cannot pass with nothing to check', async () => {
    const problems = await demoFlagProblems(database({ flaggedAccounts: 4, flaggedFarmers: 11 }), { minAccounts: 5, minFarmers: 12 });
    expect(problems.join(' ')).toMatch(/at least 5 flagged demo accounts, found 4/);
    expect(problems.join(' ')).toMatch(/at least 12 flagged demo farmers, found 11/);
  });

  it('leaves the system administrator to its own flag handling', () => {
    expect(QUERIES.unflaggedAccounts).toContain("<> 'admin@agridemo.com'");
  });
});
