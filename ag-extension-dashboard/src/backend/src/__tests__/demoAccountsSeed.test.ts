import bcrypt from 'bcryptjs';

// Plain CommonJS run by prisma/seed.cjs on every deploy.
const { lockPublicDemoAccounts, opensWithPublicPassword } = require('../../prisma/demoAccounts.cjs') as {
  opensWithPublicPassword: (lib: typeof bcrypt, passwordHash: unknown) => Promise<boolean>;
  lockPublicDemoAccounts: (deps: {
    prisma: FakePrisma;
    bcrypt: typeof bcrypt;
    lockedHash: string;
    seededEmails: string[];
  }) => Promise<{ locked: number; private: number; farmersFlagged: number }>;
};
const { PUBLIC_DEFAULT_PASSWORD } = require('../../prisma/systemAdministrator.cjs') as { PUBLIC_DEFAULT_PASSWORD: string };

interface FakeUser {
  id: string;
  email: string;
  passwordHash: string;
  isDemo: boolean;
}

interface FakeFarmer {
  id: string;
  isDemo: boolean;
  assignedOfficerId: string | null;
  userId: string | null;
}

interface StringFilter {
  endsWith?: string;
  equals?: string;
  mode?: 'insensitive';
}

interface UserWhere {
  email?: StringFilter | string;
  NOT?: UserWhere;
  OR?: UserWhere[];
  isDemo?: boolean;
  id?: string | { in: string[] };
  passwordHash?: string;
}

type Select = Partial<Record<keyof FakeUser, true>>;

const fold = (value: string, filter: StringFilter) => (filter.mode === 'insensitive' ? value.toLowerCase() : value);

/** An email filter: an exact string, or endsWith/equals with an optional case-insensitive mode. */
function matchesEmail(value: string, filter: StringFilter | string | undefined): boolean {
  if (filter === undefined) return true;
  if (typeof filter === 'string') return value === filter;
  const email = fold(value, filter);
  if (filter.endsWith !== undefined && !email.endsWith(fold(filter.endsWith, filter))) return false;
  return filter.equals === undefined || email === fold(filter.equals, filter);
}

function matchesId(id: string, filter: UserWhere['id']): boolean {
  if (filter === undefined) return true;
  return typeof filter === 'string' ? id === filter : filter.in.includes(id);
}

/** The Prisma filter shapes the helper uses, read as Prisma reads them. */
function matchesUser(user: FakeUser, where: UserWhere): boolean {
  return (
    matchesEmail(user.email, where.email) &&
    matchesId(user.id, where.id) &&
    !(where.NOT && matchesUser(user, where.NOT)) &&
    (where.OR === undefined || where.OR.some(branch => matchesUser(user, branch))) &&
    (where.isDemo === undefined || user.isDemo === where.isDemo) &&
    (where.passwordHash === undefined || user.passwordHash === where.passwordHash)
  );
}

/** Only the selected fields, as Prisma returns them. */
function pick(user: FakeUser, select: Select): Partial<FakeUser> {
  return Object.fromEntries(Object.keys(select).map(key => [key, user[key as keyof FakeUser]]));
}

class FakePrisma {
  /** Runs after the accounts are read and before they are written: someone using the app meanwhile. */
  afterRead: () => void = () => undefined;
  /** Makes flagging farmers fail, as a lost connection would. */
  failFarmers = false;

  constructor(public users: FakeUser[], public farmers: FakeFarmer[] = []) {}

  /** All or nothing, as Prisma's interactive transaction is. */
  $transaction = async <T>(work: (tx: FakePrisma) => Promise<T>): Promise<T> => {
    const users = structuredClone(this.users);
    const farmers = structuredClone(this.farmers);
    try {
      return await work(this);
    } catch (error) {
      this.users = users;
      this.farmers = farmers;
      throw error;
    }
  };

  user = {
    findMany: async ({ where, select }: { where: UserWhere; select: Select }) => {
      const rows = this.users.filter(u => matchesUser(u, where)).map(u => pick(u, select));
      this.afterRead();
      return rows;
    },
    updateMany: async ({ where, data }: { where: UserWhere; data: Partial<FakeUser> }) => {
      const hit = this.users.filter(u => matchesUser(u, where));
      hit.forEach(u => Object.assign(u, data));
      return { count: hit.length };
    },
  };

  farmer = {
    updateMany: async ({
      where,
      data,
    }: {
      where: { isDemo: boolean; OR: [{ assignedOfficerId: { in: string[] } }, { userId: { in: string[] } }] };
      data: Partial<FakeFarmer>;
    }) => {
      if (this.failFarmers) throw new Error('could not reach the database');
      const among = (id: string | null, ids: string[]) => id !== null && ids.includes(id);
      const hit = this.farmers.filter(
        f =>
          f.isDemo === where.isDemo &&
          (among(f.assignedOfficerId, where.OR[0].assignedOfficerId.in) || among(f.userId, where.OR[1].userId.in))
      );
      hit.forEach(f => Object.assign(f, data));
      return { count: hit.length };
    },
  };
}

const publicHash = bcrypt.hashSync(PUBLIC_DEFAULT_PASSWORD, 4);
const privateHash = bcrypt.hashSync('a private password nobody published', 4);
const lockedHash = bcrypt.hashSync('random', 4);
const seededEmails = ['demo@agridemo.com', 'rm.lusaka@agridemo.com'];

describe('lockPublicDemoAccounts (prisma/demoAccounts.cjs, run by every deploy)', () => {
  it('leaves an @agridemo.com account with a private password exactly as it is, farmers included', async () => {
    const prisma = new FakePrisma(
      [{ id: 'pa', email: 'pa@agridemo.com', passwordHash: privateHash, isDemo: false }],
      [{ id: 'f-pa', isDemo: false, assignedOfficerId: 'pa', userId: null }]
    );

    const result = await lockPublicDemoAccounts({ prisma, bcrypt, lockedHash, seededEmails });

    expect(prisma.users[0]).toEqual({ id: 'pa', email: 'pa@agridemo.com', passwordHash: privateHash, isDemo: false });
    expect(prisma.farmers[0].isDemo).toBe(false);
    expect(result).toEqual({ locked: 0, private: 1, farmersFlagged: 0 });
  });

  it('closes an account that still opens with the public password, and flags it and its farmers', async () => {
    const prisma = new FakePrisma(
      [{ id: 'o1', email: 'Officer.Mwale@AgriDemo.com', passwordHash: publicHash, isDemo: false }],
      [
        { id: 'f1', isDemo: false, assignedOfficerId: 'o1', userId: null },
        { id: 'f2', isDemo: false, assignedOfficerId: null, userId: 'o1' },
      ]
    );

    const result = await lockPublicDemoAccounts({ prisma, bcrypt, lockedHash, seededEmails });

    expect(prisma.users[0]).toMatchObject({ passwordHash: lockedHash, isDemo: true });
    expect(await bcrypt.compare(PUBLIC_DEFAULT_PASSWORD, prisma.users[0].passwordHash)).toBe(false);
    expect(prisma.farmers.map(f => f.isDemo)).toEqual([true, true]);
    expect(result).toEqual({ locked: 1, private: 0, farmersFlagged: 2 });
  });

  it("never touches the system administrator's own row, which systemAdministrator.cjs handles", async () => {
    const prisma = new FakePrisma([{ id: 'a1', email: 'admin@agridemo.com', passwordHash: publicHash, isDemo: false }]);

    const result = await lockPublicDemoAccounts({ prisma, bcrypt, lockedHash, seededEmails });

    expect(prisma.users[0]).toEqual({ id: 'a1', email: 'admin@agridemo.com', passwordHash: publicHash, isDemo: false });
    expect(result).toEqual({ locked: 0, private: 0, farmersFlagged: 0 });
  });

  it('closes a look-alike of the admin address on the public password, which nothing else would', async () => {
    const prisma = new FakePrisma([{ id: 'a2', email: 'Admin@AgriDemo.com', passwordHash: publicHash, isDemo: false }]);

    await lockPublicDemoAccounts({ prisma, bcrypt, lockedHash, seededEmails });

    expect(prisma.users[0]).toMatchObject({ passwordHash: lockedHash, isDemo: true });
  });

  it('never touches an account outside @agridemo.com, even on the public password', async () => {
    const prisma = new FakePrisma([{ id: 'r1', email: 'grace@example.org', passwordHash: publicHash, isDemo: false }]);

    await lockPublicDemoAccounts({ prisma, bcrypt, lockedHash, seededEmails });

    expect(prisma.users[0]).toMatchObject({ passwordHash: publicHash, isDemo: false });
  });

  it('flags the farmers of seeded accounts already closed by their own upsert, and nothing else', async () => {
    const prisma = new FakePrisma(
      [
        { id: 'rm', email: 'rm.lusaka@agridemo.com', passwordHash: lockedHash, isDemo: true },
        { id: 'pa', email: 'pa@agridemo.com', passwordHash: privateHash, isDemo: false },
      ],
      [
        { id: 'f-rm', isDemo: false, assignedOfficerId: 'rm', userId: null },
        { id: 'f-pa', isDemo: false, assignedOfficerId: 'pa', userId: null },
      ]
    );

    const result = await lockPublicDemoAccounts({ prisma, bcrypt, lockedHash, seededEmails });

    expect(prisma.users.map(u => u.passwordHash)).toEqual([lockedHash, privateHash]);
    expect(prisma.farmers.map(f => [f.id, f.isDemo])).toEqual([['f-rm', true], ['f-pa', false]]);
    expect(result).toEqual({ locked: 0, private: 1, farmersFlagged: 1 });
  });

  it("leaves the farmers of a person's account alone even when that account is flagged demo", async () => {
    const prisma = new FakePrisma(
      [{ id: 'pa', email: 'pa@agridemo.com', passwordHash: privateHash, isDemo: true }],
      [
        { id: 'f1', isDemo: false, assignedOfficerId: 'pa', userId: null },
        { id: 'f2', isDemo: false, assignedOfficerId: null, userId: 'pa' },
      ]
    );

    const result = await lockPublicDemoAccounts({ prisma, bcrypt, lockedHash, seededEmails });

    expect(prisma.users[0]).toMatchObject({ passwordHash: privateHash, isDemo: true });
    expect(prisma.farmers.map(f => f.isDemo)).toEqual([false, false]);
    expect(result.farmersFlagged).toBe(0);
  });

  it("does not take a look-alike of a seeded address for the seed's own account", async () => {
    const prisma = new FakePrisma(
      [{ id: 'look', email: 'Demo@AgriDemo.com', passwordHash: privateHash, isDemo: false }],
      [{ id: 'f-look', isDemo: false, assignedOfficerId: 'look', userId: null }]
    );

    const result = await lockPublicDemoAccounts({ prisma, bcrypt, lockedHash, seededEmails });

    expect(prisma.farmers[0].isDemo).toBe(false);
    expect(result).toEqual({ locked: 0, private: 1, farmersFlagged: 0 });
  });

  it('keeps a password someone changes while the seed runs, and leaves that account\'s farmers alone', async () => {
    const prisma = new FakePrisma(
      [
        { id: 'o1', email: 'officer.osei@agridemo.com', passwordHash: publicHash, isDemo: false },
        { id: 'o2', email: 'officer.mwale@agridemo.com', passwordHash: publicHash, isDemo: false },
      ],
      [
        { id: 'f-o1', isDemo: false, assignedOfficerId: 'o1', userId: null },
        { id: 'f-o2', isDemo: false, assignedOfficerId: 'o2', userId: null },
      ]
    );
    prisma.afterRead = () => {
      prisma.users[0].passwordHash = privateHash;
    };

    const result = await lockPublicDemoAccounts({ prisma, bcrypt, lockedHash, seededEmails });

    expect(prisma.users[0]).toMatchObject({ passwordHash: privateHash, isDemo: false });
    expect(prisma.users[1]).toMatchObject({ passwordHash: lockedHash, isDemo: true });
    expect(prisma.farmers.map(f => [f.id, f.isDemo])).toEqual([['f-o1', false], ['f-o2', true]]);
    expect(result).toEqual({ locked: 1, private: 1, farmersFlagged: 1 });
  });

  it('closes no account when its farmers cannot be flagged, so the next run still finds them', async () => {
    const prisma = new FakePrisma(
      [{ id: 'o1', email: 'officer.osei@agridemo.com', passwordHash: publicHash, isDemo: false }],
      [{ id: 'f-o1', isDemo: false, assignedOfficerId: 'o1', userId: null }]
    );
    prisma.failFarmers = true;

    await expect(lockPublicDemoAccounts({ prisma, bcrypt, lockedHash, seededEmails })).rejects.toThrow('could not reach the database');
    expect(prisma.users[0]).toMatchObject({ passwordHash: publicHash, isDemo: false });

    prisma.failFarmers = false;
    const retry = await lockPublicDemoAccounts({ prisma, bcrypt, lockedHash, seededEmails });
    expect(retry).toMatchObject({ locked: 1, farmersFlagged: 1 });
    expect(prisma.farmers[0].isDemo).toBe(true);
  });

  it('treats a missing or malformed hash as private, never throwing', async () => {
    await expect(opensWithPublicPassword(bcrypt, '')).resolves.toBe(false);
    await expect(opensWithPublicPassword(bcrypt, null)).resolves.toBe(false);
    await expect(opensWithPublicPassword(bcrypt, 'not-a-bcrypt-hash')).resolves.toBe(false);
    await expect(opensWithPublicPassword(bcrypt, publicHash)).resolves.toBe(true);
  });
});
