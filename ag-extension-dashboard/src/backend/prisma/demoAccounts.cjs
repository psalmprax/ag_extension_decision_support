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

/** Every @agridemo.com account except the system administrator. */
const agridemoAccount = {
  email: { endsWith: '@agridemo.com', mode: 'insensitive' },
  NOT: { email: { equals: SYSTEM_ADMIN_EMAIL, mode: 'insensitive' } },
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
 * Closes every @agridemo.com account that still opens with the public password and flags
 * the farmers of demo accounts. Logs nothing: callers report the counts.
 *
 * @param {{ prisma: any, bcrypt: { compare: Function }, lockedHash: string }} deps
 * @returns {Promise<{ locked: number, leftAlone: number, farmersFlagged: number }>}
 */
async function lockPublicDemoAccounts({ prisma, bcrypt, lockedHash }) {
  const accounts = await prisma.user.findMany({ where: agridemoAccount, select: { id: true, passwordHash: true } });
  const open = [];
  for (const account of accounts) {
    if (await opensWithPublicPassword(bcrypt, account.passwordHash)) open.push(account.id);
  }
  const locked = open.length
    ? (await prisma.user.updateMany({ where: { id: { in: open } }, data: { isDemo: true, passwordHash: lockedHash } })).count
    : 0;

  // A demo account's farmers are demo data too; the farmers of a person's account are not.
  const demoAccount = { ...agridemoAccount, isDemo: true };
  const farmers = await prisma.farmer.updateMany({
    where: { isDemo: false, OR: [{ assignedOfficer: { is: demoAccount } }, { user: { is: demoAccount } }] },
    data: { isDemo: true },
  });
  return { locked, leftAlone: accounts.length - open.length, farmersFlagged: farmers.count };
}

module.exports = { agridemoAccount, opensWithPublicPassword, lockPublicDemoAccounts };
