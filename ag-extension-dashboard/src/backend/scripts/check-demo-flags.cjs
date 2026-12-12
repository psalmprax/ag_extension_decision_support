#!/usr/bin/env node
/**
 * Fails when a seeded demo account or demo farmer is not flagged as demo.
 *
 * The read-only demo guard and every demo/real split key off is_demo, and the seeds'
 * password is public, so an unflagged @agridemo.com account that still opens with it is a
 * real account anyone can sign in to. An @agridemo.com account with a private password was
 * made by a person and is not demo data (prisma/demoAccounts.cjs leaves it alone). The system
 * administrator (admin@agridemo.com) is left out: prisma/systemAdministrator.cjs manages it.
 *
 * Usage: DATABASE_URL=postgresql://... node scripts/check-demo-flags.cjs
 */
'use strict';

const bcrypt = require('bcryptjs');
const { SEEDED_DEMO_EMAILS, opensWithPublicPassword, opensWithPublicPasswordSql } = require('../prisma/demoAccounts.cjs');

const DEMO_ACCOUNT = "lower(u.email) LIKE '%@agridemo.com' AND lower(u.email) <> 'admin@agridemo.com'";

// The seed's evidence that an account's farmers are demo data: it is one of the seed's own named
// accounts, or it still opens with the published password. A person's own @agridemo.com account,
// flagged demo or not, is neither, and its farmers are real (prisma/demoAccounts.cjs).
const SEEDED = SEEDED_DEMO_EMAILS.map((email) => {
  if (!/^[a-z0-9.@-]+$/.test(email)) throw new Error(`check-demo-flags: unexpected seeded address ${email}`);
  return `'${email}'`;
}).join(', ');
const SEED_DEMO_ACCOUNT = `${DEMO_ACCOUNT} AND (lower(u.email) IN (${SEEDED}) OR ${opensWithPublicPasswordSql('u.password_hash')})`;

// A demo farmer: one of the seeded d1… farmers, or one assigned to or signed in as such an account.
const DEMO_FARMER = `(f.id::text LIKE 'd1000000-%'
    OR f.assigned_officer_id IN (SELECT u.id FROM users u WHERE ${SEED_DEMO_ACCOUNT})
    OR f.user_id IN (SELECT u.id FROM users u WHERE ${SEED_DEMO_ACCOUNT}))`;

const QUERIES = {
  unflaggedAccounts: `SELECT u.email, u.password_hash FROM users u WHERE ${DEMO_ACCOUNT} AND u.is_demo = false ORDER BY u.email`,
  unflaggedFarmers: `SELECT f.id::text AS id FROM farmers f WHERE ${DEMO_FARMER} AND f.is_demo = false ORDER BY f.id`,
  flaggedAccounts: `SELECT count(*)::int AS n FROM users u WHERE ${DEMO_ACCOUNT} AND u.is_demo = true`,
  flaggedFarmers: `SELECT count(*)::int AS n FROM farmers f WHERE ${DEMO_FARMER} AND f.is_demo = true`,
};

const opensWithSeedPassword = (passwordHash) => opensWithPublicPassword(bcrypt, passwordHash);

/** The problems found, as sentences; none means every demo record is flagged. */
async function demoFlagProblems(query, { minAccounts = 1, minFarmers = 1, opensWithPublic = opensWithSeedPassword } = {}) {
  const problems = [];
  // Unflagged and still on the public password: anyone can sign in with full access. Unflagged
  // with a private password: a person's own account, not demo data.
  const accounts = [];
  for (const row of (await query(QUERIES.unflaggedAccounts)).rows) {
    if (await opensWithPublic(row.password_hash)) accounts.push(row.email);
  }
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
