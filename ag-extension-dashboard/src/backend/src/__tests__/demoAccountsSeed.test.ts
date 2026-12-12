import bcrypt from 'bcryptjs';

// Plain CommonJS run by prisma/seed.cjs on every deploy.
const { lockPublicDemoAccounts, opensWithPublicPassword } = require('../../prisma/demoAccounts.cjs') as {
  opensWithPublicPassword: (lib: typeof bcrypt, passwordHash: unknown) => Promise<boolean>;
  lockPublicDemoAccounts: (deps: {
    prisma: FakePrisma;
    bcrypt: typeof bcrypt;
    lockedHash: string;
  }) => Promise<{ locked: number; leftAlone: number; farmersFlagged: number }>;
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
  email?: StringFilter;
  NOT?: UserWhere;
  isDemo?: boolean;
  id?: { in: string[] };
}

const fold = (value: string, filter: StringFilter) => (filter.mode === 'insensitive' ? value.toLowerCase() : value);

/** The Prisma filter shapes the helper uses, read as Prisma reads them. */
function matchesUser(user: FakeUser, where: UserWhere): boolean {
  if (where.email) {
    const email = fold(user.email, where.email);
    if (where.email.endsWith !== undefined && !email.endsWith(fold(where.email.endsWith, where.email))) return false;
    if (where.email.equals !== undefined && email !== fold(where.email.equals, where.email)) return false;
  }
  if (where.NOT && matchesUser(user, where.NOT)) return false;
  if (where.isDemo !== undefined && user.isDemo !== where.isDemo) return false;
  if (where.id && !where.id.in.includes(user.id)) return false;
  return true;
}

class FakePrisma {
  constructor(public users: FakeUser[], public farmers: FakeFarmer[] = []) {}

  user = {
    findMany: async ({ where }: { where: UserWhere }) =>
      this.users.filter(u => matchesUser(u, where)).map(u => ({ id: u.id, passwordHash: u.passwordHash })),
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
      where: { isDemo: boolean; OR: [{ assignedOfficer: { is: UserWhere } }, { user: { is: UserWhere } }] };
      data: Partial<FakeFarmer>;
    }) => {
      const account = (id: string | null, filter: UserWhere) => {
        const user = this.users.find(u => u.id === id);
        return user !== undefined && matchesUser(user, filter);
      };
      const hit = this.farmers.filter(
        f =>
          f.isDemo === where.isDemo &&
          (account(f.assignedOfficerId, where.OR[0].assignedOfficer.is) || account(f.userId, where.OR[1].user.is))
      );
      hit.forEach(f => Object.assign(f, data));
      return { count: hit.length };
    },
  };
}

const publicHash = bcrypt.hashSync(PUBLIC_DEFAULT_PASSWORD, 4);
const privateHash = bcrypt.hashSync('a private password nobody published', 4);
const lockedHash = bcrypt.hashSync('random', 4);

describe('lockPublicDemoAccounts (prisma/demoAccounts.cjs, run by every deploy)', () => {
  it('leaves an @agridemo.com account with a private password exactly as it is, farmers included', async () => {
    const prisma = new FakePrisma(
      [{ id: 'pa', email: 'pa@agridemo.com', passwordHash: privateHash, isDemo: false }],
      [{ id: 'f-pa', isDemo: false, assignedOfficerId: 'pa', userId: null }]
    );

    const result = await lockPublicDemoAccounts({ prisma, bcrypt, lockedHash });

    expect(prisma.users[0]).toEqual({ id: 'pa', email: 'pa@agridemo.com', passwordHash: privateHash, isDemo: false });
    expect(prisma.farmers[0].isDemo).toBe(false);
    expect(result).toEqual({ locked: 0, leftAlone: 1, farmersFlagged: 0 });
  });

  it('closes an account that still opens with the public password, and flags it and its farmers', async () => {
    const prisma = new FakePrisma(
      [{ id: 'o1', email: 'Officer.Mwale@AgriDemo.com', passwordHash: publicHash, isDemo: false }],
      [
        { id: 'f1', isDemo: false, assignedOfficerId: 'o1', userId: null },
        { id: 'f2', isDemo: false, assignedOfficerId: null, userId: 'o1' },
      ]
    );

    const result = await lockPublicDemoAccounts({ prisma, bcrypt, lockedHash });

    expect(prisma.users[0]).toMatchObject({ passwordHash: lockedHash, isDemo: true });
    expect(await bcrypt.compare(PUBLIC_DEFAULT_PASSWORD, prisma.users[0].passwordHash)).toBe(false);
    expect(prisma.farmers.map(f => f.isDemo)).toEqual([true, true]);
    expect(result).toEqual({ locked: 1, leftAlone: 0, farmersFlagged: 2 });
  });

  it('never touches the system administrator, whatever its password or spelling', async () => {
    const prisma = new FakePrisma([
      { id: 'a1', email: 'Admin@AgriDemo.com', passwordHash: publicHash, isDemo: false },
    ]);

    const result = await lockPublicDemoAccounts({ prisma, bcrypt, lockedHash });

    expect(prisma.users[0]).toEqual({ id: 'a1', email: 'Admin@AgriDemo.com', passwordHash: publicHash, isDemo: false });
    expect(result).toEqual({ locked: 0, leftAlone: 0, farmersFlagged: 0 });
  });

  it('never touches an account outside @agridemo.com, even on the public password', async () => {
    const prisma = new FakePrisma([{ id: 'r1', email: 'grace@example.org', passwordHash: publicHash, isDemo: false }]);

    await lockPublicDemoAccounts({ prisma, bcrypt, lockedHash });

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

    const result = await lockPublicDemoAccounts({ prisma, bcrypt, lockedHash });

    expect(prisma.users.map(u => u.passwordHash)).toEqual([lockedHash, privateHash]);
    expect(prisma.farmers.map(f => [f.id, f.isDemo])).toEqual([['f-rm', true], ['f-pa', false]]);
    expect(result).toEqual({ locked: 0, leftAlone: 2, farmersFlagged: 1 });
  });

  it('treats a missing or malformed hash as private, never throwing', async () => {
    await expect(opensWithPublicPassword(bcrypt, '')).resolves.toBe(false);
    await expect(opensWithPublicPassword(bcrypt, null)).resolves.toBe(false);
    await expect(opensWithPublicPassword(bcrypt, 'not-a-bcrypt-hash')).resolves.toBe(false);
    await expect(opensWithPublicPassword(bcrypt, publicHash)).resolves.toBe(true);
  });
});
