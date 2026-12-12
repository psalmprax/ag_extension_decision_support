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
 * Closes every @agridemo.com account that still opens with the public password, and flags
 * the farmers of those accounts and of the seed's own named accounts (seededEmails). Logs
 * nothing: callers report the counts.
 *
 * @param {{ prisma: any, bcrypt: { compare: Function }, lockedHash: string, seededEmails: string[] }} deps
 * @returns {Promise<{ locked: number, private: number, farmersFlagged: number }>}
 */
async function lockPublicDemoAccounts({ prisma, bcrypt, lockedHash, seededEmails }) {
  const seeded = new Set(seededEmails.map((email) => email.toLowerCase()));
  const accounts = await prisma.user.findMany({
    where: agridemoAccount,
    select: { id: true, email: true, passwordHash: true },
  });
  const open = [];
  for (const account of accounts) {
    if (await opensWithPublicPassword(bcrypt, account.passwordHash)) open.push(account);
  }
  // Only while the hash is still the public one read above: a password changed meanwhile stays.
  const locked = open.length
    ? (
        await prisma.user.updateMany({
          where: { OR: open.map((account) => ({ id: account.id, passwordHash: account.passwordHash })) },
          data: { isDemo: true, passwordHash: lockedHash },
        })
      ).count
    : 0;

  // The farmers of demo accounts are demo data too; those of a person's account are not, even
  // when that account is flagged.
  const demoIds = [...open.map((account) => account.id), ...accounts.filter((a) => seeded.has(a.email.toLowerCase())).map((a) => a.id)];
  const farmersFlagged = demoIds.length
    ? (
        await prisma.farmer.updateMany({
          where: { isDemo: false, OR: [{ assignedOfficerId: { in: demoIds } }, { userId: { in: demoIds } }] },
          data: { isDemo: true },
        })
      ).count
    : 0;
  const ownAccounts = accounts.filter((a) => !seeded.has(a.email.toLowerCase())).length;
  return { locked, private: ownAccounts - open.length, farmersFlagged };
}

module.exports = { agridemoAccount, opensWithPublicPassword, lockPublicDemoAccounts };
