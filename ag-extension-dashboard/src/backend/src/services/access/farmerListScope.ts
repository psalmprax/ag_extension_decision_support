import type { Prisma } from '@prisma/client';
import { getPrisma } from '@/services/prismaService';
import { getPrincipalTenantId } from '@/services/dataGovernanceService';
import { demoWhere } from '@/services/demoScope';
import { farmerRecordFilter } from '@/services/demoRecordScope';

export interface FarmerListViewer {
    userId: string;
    role: string;
    isDemo?: boolean;
    tenantId?: string | null;
}

export interface FarmerListOptions {
    /** An administrator inspecting demo records (dataset=demo) instead of real ones. */
    demoDataset?: boolean;
    /** Narrow to one region: administrators only, as everyone else already has theirs. */
    region?: string;
    /** Tests may read a fixture that has no organisation; nothing else may. */
    allowTestFixture?: boolean;
}

/**
 * Whose farmers the Farmers list and its export show, as a Prisma `where`, by the same rule as
 * farmerScopeSql (which every SQL list uses): an administrator everyone, a regional manager their
 * region, an officer the farmers assigned to them, a farmer only themselves, each within their own
 * organisation, and anyone else no one. A manager with no region on record sees no farmers. Demo
 * records are kept apart, and erased farmers are left out: they are kept only for their history.
 *
 * Null when the person belongs to no organisation and so may see no farmers.
 */
export async function farmerListWhere(
    viewer: FarmerListViewer,
    options: FarmerListOptions = {},
): Promise<Prisma.FarmerWhereInput | null> {
    // Not erased. The flag may be empty on older rows, which count as active (as COALESCE does in SQL):
    // a NOT on a nullable column would leave those out too.
    const notErased: Prisma.FarmerWhereInput = { OR: [{ isActive: true }, { isActive: null }] };
    const and: Prisma.FarmerWhereInput[] = [farmerRecordFilter(options.demoDataset === true), notErased];
    const where: Prisma.FarmerWhereInput = { AND: and };
    if (!options.demoDataset) Object.assign(where, demoWhere(viewer));

    if (viewer.role === 'admin') {
        if (options.region) where.region = options.region;
        return where;
    }

    const tenantId = viewer.tenantId || await getPrincipalTenantId(viewer.userId);
    if (tenantId) where.tenantId = tenantId;
    else if (!(process.env.NODE_ENV === 'test' && options.allowTestFixture)) return null;

    switch (viewer.role) {
        case 'extension_officer':
            where.assignedOfficerId = viewer.userId;
            break;
        case 'regional_manager': {
            const manager = await getPrisma().user.findUnique({ where: { id: viewer.userId }, select: { region: true } });
            if (manager?.region) where.region = manager.region;
            else where.id = { in: [] };
            break;
        }
        case 'farmer':
            where.userId = viewer.userId;
            break;
        default:
            where.id = { in: [] };
    }
    return where;
}
