#!/usr/bin/env node
/**
 * Fails when a seeded demo account or demo farmer is not flagged as demo.
 *
 * The read-only demo guard and every demo/real split key off is_demo, and the seeds'
 * password is public, so an unflagged @agridemo.com account is a real account that anyone
 * can sign in to. The system administrator (admin@agridemo.com) is left out:
 * prisma/systemAdministrator.cjs manages its flag.
 *
 * Usage: DATABASE_URL=postgresql://... node scripts/check-demo-flags.cjs
 */
'use strict';

const DEMO_ACCOUNT = "lower(u.email) LIKE '%@agridemo.com' AND lower(u.email) <> 'admin@agridemo.com'";

// A demo farmer: one of the seeded d1… farmers, or one assigned to or signed in as a demo account.
const DEMO_FARMER = `(f.id::text LIKE 'd1000000-%'
    OR f.assigned_officer_id IN (SELECT u.id FROM users u WHERE ${DEMO_ACCOUNT})
    OR f.user_id IN (SELECT u.id FROM users u WHERE ${DEMO_ACCOUNT}))`;

const QUERIES = {
  unflaggedAccounts: `SELECT u.email FROM users u WHERE ${DEMO_ACCOUNT} AND u.is_demo = false ORDER BY u.email`,
  unflaggedFarmers: `SELECT f.id::text AS id FROM farmers f WHERE ${DEMO_FARMER} AND f.is_demo = false ORDER BY f.id`,
  flaggedAccounts: `SELECT count(*)::int AS n FROM users u WHERE ${DEMO_ACCOUNT} AND u.is_demo = true`,
  flaggedFarmers: `SELECT count(*)::int AS n FROM farmers f WHERE ${DEMO_FARMER} AND f.is_demo = true`,
};

/** The problems found, as sentences; none means every demo record is flagged. */
async function demoFlagProblems(query, { minAccounts = 1, minFarmers = 1 } = {}) {
  const problems = [];
  const accounts = (await query(QUERIES.unflaggedAccounts)).rows.map((row) => row.email);
  if (accounts.length) problems.push(`Demo accounts not flagged as demo (public password, full access): ${accounts.join(', ')}`);
  const farmers = (await query(QUERIES.unflaggedFarmers)).rows.map((row) => row.id);
  if (farmers.length) problems.push(`Demo farmers not flagged as demo (shown as real farmers): ${farmers.join(', ')}`);
  const flaggedAccounts = (await query(QUERIES.flaggedAccounts)).rows[0].n;
  const flaggedFarmers = (await query(QUERIES.flaggedFarmers)).rows[0].n;
  if (flaggedAccounts < minAccounts) problems.push(`Expected at least ${minAccounts} flagged demo accounts, found ${flaggedAccounts}: was the database seeded?`);
  if (flaggedFarmers < minFarmers) problems.push(`Expected at least ${minFarmers} flagged demo farmers, found ${flaggedFarmers}: was the database seeded?`);
  return problems;
}

module.exports = { QUERIES, demoFlagProblems };

if (require.main === module) {
  const { Client } = require('pg');
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  (async () => {
    await client.connect();
    // prisma/seed.cjs makes the demo officer, four regional managers and 12 demo farmers.
    const problems = await demoFlagProblems((sql) => client.query(sql), { minAccounts: 5, minFarmers: 12 });
    await client.end();
    if (problems.length) {
      for (const problem of problems) console.error(problem);
      process.exit(1);
    }
    console.log('Every seeded demo account and demo farmer is flagged as demo.');
  })().catch((error) => {
    console.error(`check-demo-flags: ${error.message}`);
    process.exit(2);
  });
}
