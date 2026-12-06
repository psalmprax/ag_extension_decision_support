import { getPrisma } from '@/services/prismaService';
import { REAL_WORLD_TENANT_ID } from '@/seed/realWorldSeed';

/** The client, or a transaction on it: only user lookups are needed. */
type Prisma = Pick<ReturnType<typeof getPrisma>, 'user'>;

interface Creator {
    userId?: string;
    role?: string;
}

/**
 * The officer a farmer is assigned to, and the organisation (tenant) the farmer belongs to as a
 * result: farmers are only visible inside one organisation, so a farmer is always in their
 * officer's organisation.
 */
export type OfficerAssignment =
    | { ok: true; officerId: string | null; tenantId: string | null }
    | { ok: false; status: number; error: string; code: string };

interface AssignmentOptions {
    /** For a farmer that already exists: their organisation, which an officer must share. */
    farmerTenantId?: string | null;
}

interface AccountRow {
    region: string | null;
    tenantId: string | null;
}

interface OfficerRow extends AccountRow {
    id: string;
    role: string | null;
    isActive: boolean | null;
    isDemo: boolean | null;
}

function refuse(status: number, code: string, error: string): OfficerAssignment {
    return { ok: false, status, code, error };
}

async function findAccount(prisma: Prisma, userId: string): Promise<AccountRow> {
    const account = await prisma.user.findUnique({ where: { id: userId }, select: { region: true, tenantId: true } });
    return { region: account?.region ?? null, tenantId: account?.tenantId ?? null };
}

async function findOfficer(prisma: Prisma, officerId: string): Promise<OfficerRow | null> {
    const officer = await prisma.user.findUnique({
        where: { id: officerId },
        select: { id: true, role: true, region: true, isActive: true, isDemo: true, tenantId: true },
    });
    return officer ? { ...officer, tenantId: officer.tenantId ?? null } : null;
}

/** An officer's farmers are their own, in the officer's region when one is on file, and organisation. */
async function officerOwnFarmer(prisma: Prisma, officerId: string, farmerRegion: unknown): Promise<OfficerAssignment> {
    const officer = await findAccount(prisma, officerId);
    if (officer.region && farmerRegion !== officer.region) {
        return refuse(403, 'FARMER_OUTSIDE_OFFICER_REGION',
            'Extension officers can only register farmers in their own region');
    }
    return { ok: true, officerId, tenantId: officer.tenantId };
}

/**
 * The organisation a farmer assigned to this officer belongs to, or a refusal: an officer with no
 * organisation, or from another one than `required` (the farmer's, or the manager's), could never
 * see the farmer. `undefined` means any organisation will do (an administrator's new farmer).
 *
 * The live checks' fixture organisation is apart: its farmers are deleted whenever the fixtures
 * are reset (seed/realWorldReset.ts). A farmer already there may stay; a new farmer may join it only
 * when someone in it registers them (`actorTenant`, with `isNew`); no other farmer ever joins it.
 */
function officerOrganisation(officer: OfficerRow, required: string | null | undefined, actorTenant: string | null, isNew: boolean): OfficerAssignment {
    if (!officer.tenantId) {
        return refuse(400, 'OFFICER_WITHOUT_ORGANISATION',
            'The selected extension officer is not linked to an organisation');
    }
    if (required !== undefined && officer.tenantId !== required) {
        return refuse(403, 'OFFICER_OUTSIDE_ORGANISATION',
            'The selected extension officer works for another organisation');
    }
    const fixtureRegistration = isNew && actorTenant === REAL_WORLD_TENANT_ID;
    if (officer.tenantId === REAL_WORLD_TENANT_ID && required !== REAL_WORLD_TENANT_ID && !fixtureRegistration) {
        return refuse(403, 'OFFICER_IN_TEST_ORGANISATION',
            'The selected extension officer is a test account: a real farmer cannot be assigned to one');
    }
    return { ok: true, officerId: officer.id, tenantId: officer.tenantId };
}

/**
 * Decides which extension officer a newly registered farmer is assigned to.
 *
 * - An extension officer's farmers are always theirs, and registered in the
 *   officer's own region (an officer with no region on file is not limited).
 * - An admin may name any active, real extension officer.
 * - A regional manager registers farmers in their own region only, and may
 *   name only an active, real extension officer from that region — otherwise
 *   a manager could hand farmers to staff they do not supervise, and the
 *   farmer would drop out of the manager's own (region-scoped) list.
 *
 * The farmer belongs to their officer's organisation. A manager may name only an officer of their
 * own organisation; an existing farmer (`farmerTenantId`) only an officer of theirs. An unassigned
 * farmer belongs to the organisation of whoever registers them.
 */
export async function resolveCreationOfficer(
    prisma: Prisma,
    creator: Creator,
    requestedOfficerId: unknown,
    farmerRegion: unknown,
    options: AssignmentOptions = {},
): Promise<OfficerAssignment> {
    const { role, userId } = creator;
    if (role === 'extension_officer' && userId) return officerOwnFarmer(prisma, userId, farmerRegion);
    const account = userId ? await findAccount(prisma, userId) : { region: null, tenantId: null };
    if (role !== 'admin' && role !== 'regional_manager') return { ok: true, officerId: null, tenantId: account.tenantId };

    const region = role === 'regional_manager' ? account.region ?? '' : null;
    if (region !== null && (!region || farmerRegion !== region)) {
        return refuse(403, 'FARMER_OUTSIDE_MANAGER_REGION',
            'Regional managers can only register farmers in their own region');
    }

    if (typeof requestedOfficerId !== 'string' || !requestedOfficerId) {
        return { ok: true, officerId: null, tenantId: options.farmerTenantId ?? account.tenantId };
    }

    const officer = await findOfficer(prisma, requestedOfficerId);
    const usable = officer && officer.role === 'extension_officer'
        && officer.isActive !== false && officer.isDemo !== true;
    if (!usable) {
        return refuse(400, 'OFFICER_NOT_ASSIGNABLE', 'The selected extension officer is not available');
    }
    if (region !== null && officer.region !== region) {
        return refuse(403, 'OFFICER_OUTSIDE_MANAGER_REGION',
            'Regional managers can only assign officers from their own region');
    }
    const required = options.farmerTenantId ?? (role === 'regional_manager' ? account.tenantId : undefined);
    return officerOrganisation(officer, required, account.tenantId, !('farmerTenantId' in options));
}
