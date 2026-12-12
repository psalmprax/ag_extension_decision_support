'use strict';

/**
 * Seeded demo accounts that still open with the public password.
 *
 * The seeds' password ("password123") is published in this repository, so an
 * @agridemo.com account that still opens with it is one anyone can sign in to. Such an
 * account is made read-only (isDemo) and closed to that password (a random one).
 *
 * An @agridemo.com account with a private password was made by a person (production has
 * one), so it is never touched: not its password, not its demo flag, not its farmers.
 * The system administrator keeps its own handling (systemAdministrator.cjs).
 */

const { SYSTEM_ADMIN_EMAIL, PUBLIC_DEFAULT_PASSWORD } = require('./systemAdministrator.cjs');

/** The seed's own named demo accounts (seed.cjs upserts them; check-demo-flags.cjs reads them). */
const DEMO_OFFICER_EMAIL = 'demo@agridemo.com';
const REGIONAL_MANAGERS = [
  { email: 'rm.lilongwe@agridemo.com', firstName: 'Grace', lastName: 'Banda', region: 'Lilongwe' },
  { email: 'rm.kumasi@agridemo.com', firstName: 'Kwame', lastName: 'Asante', region: 'Kumasi' },
  { email: 'rm.lusaka@agridemo.com', firstName: 'Blessing', lastName: 'Zulu', region: 'Lusaka' },
  { email: 'rm.dhaka@agridemo.com', firstName: 'Rahima', lastName: 'Begum', region: 'Dhaka' },
];
const SEEDED_DEMO_EMAILS = [DEMO_OFFICER_EMAIL, ...REGIONAL_MANAGERS.map((rm) => rm.email)];

/** Every @agridemo.com account except the system administrator's own row. */
const agridemoAccount = {
  email: { endsWith: '@agridemo.com', mode: 'insensitive' },
  NOT: { email: SYSTEM_ADMIN_EMAIL },
};

/** True only when the stored hash opens with the public password; never throws. */
async function opensWithPublicPassword(bcrypt, passwordHash) {
  if (typeof passwordHash !== 'string' || passwordHash === '') return false;
  try {
    return await bcrypt.compare(PUBLIC_DEFAULT_PASSWORD, passwordHash);
  } catch {
    return false;
  }
}

/**
 * The same test in SQL, for a password-hash column: pgcrypto's crypt() (the migrations install
 * it) reads $2a$ hashes, and $2b$/$2y$ hash a short ASCII password the same way, so they are
 * read as $2a$. Keep seed-quality-data.sql's copy in step.
 */
function opensWithPublicPasswordSql(column) {
  if (!/^[a-z_.]+$/.test(column) || !/^[A-Za-z0-9]+$/.test(PUBLIC_DEFAULT_PASSWORD)) {
    throw new Error('opensWithPublicPasswordSql: unexpected column or password');
  }
  const asA = `'$2a$' || substr(${column}, 5)`;
  return `(${column} ~ '^\\$2[aby]\\$' AND crypt('${PUBLIC_DEFAULT_PASSWORD}', ${asA}) = ${asA})`;
}

/**
 * Closes every @agridemo.com account that still opens with the public password, and flags
 * the farmers of the accounts it closed and of the seed's own named accounts (seededEmails).
 * The writes are one transaction: if the farmers cannot be flagged, no account is closed, so
 * the next run still finds them. Logs nothing: callers report the counts.
 *
 * @param {{ prisma: any, bcrypt: { compare: Function }, lockedHash: string, seededEmails: string[] }} deps
 * @returns {Promise<{ locked: number, private: number, farmersFlagged: number }>}
 */
async function lockPublicDemoAccounts({ prisma, bcrypt, lockedHash, seededEmails }) {
  // The seed upserts exactly these lowercase addresses; a look-alike in other letters is not its own.
  const seeded = new Set(seededEmails.map((email) => email.toLowerCase()));
  const accounts = await prisma.user.findMany({
    where: agridemoAccount,
    select: { id: true, email: true, passwordHash: true },
  });
  const open = [];
  for (const account of accounts) {
    if (await opensWithPublicPassword(bcrypt, account.passwordHash)) open.push(account);
  }
  const seededIds = accounts.filter((a) => seeded.has(a.email)).map((a) => a.id);

  const { closed, farmersFlagged } = await prisma.$transaction(async (tx) => {
    const closedIds = [];
    for (const account of open) {
      // Only while the hash is still the public one read above: a password changed meanwhile stays.
      const { count } = await tx.user.updateMany({
        where: { id: account.id, passwordHash: account.passwordHash },
        data: { isDemo: true, passwordHash: lockedHash },
      });
      if (count === 1) closedIds.push(account.id);
    }
    // The farmers of demo accounts are demo data too; those of a person's account are not, even
    // when that account is flagged.
    const demoIds = [...closedIds, ...seededIds];
    const flagged = demoIds.length
      ? (
          await tx.farmer.updateMany({
            where: { isDemo: false, OR: [{ assignedOfficerId: { in: demoIds } }, { userId: { in: demoIds } }] },
            data: { isDemo: true },
          })
        ).count
      : 0;
    return { closed: closedIds, farmersFlagged: flagged };
  });

  const ownAccounts = accounts.length - seededIds.length;
  return { locked: closed.length, private: ownAccounts - closed.length, farmersFlagged };
}

module.exports = {
  DEMO_OFFICER_EMAIL,
  REGIONAL_MANAGERS,
  SEEDED_DEMO_EMAILS,
  agridemoAccount,
  opensWithPublicPassword,
  opensWithPublicPasswordSql,
  lockPublicDemoAccounts,
};
