import { query } from '@/services/databaseService';
import { logger } from '@/utils/logger';
import type { KnowledgeRetrievalScope } from './types';
import { reviewFarmerAccessSql } from './reviewAccess';

/** Resolved location/crop context for personalizing answers. */
export interface UserLocation {
    crop: string | undefined;
    country?: string;
    location?: string;
    region?: string;
    lat?: number;
    lng?: number;
    retrievalScope?: KnowledgeRetrievalScope;
}

interface UserRegionRow {
    region: string | null;
    country: string | null;
}

interface FarmerContextRow {
    farmer_id: string;
    location: string | null;
    region: string | null;
    location_lat: string | number | null;
    location_lng: string | number | null;
    crops: string[] | null;
    country: string | null;
}

interface ScopedContextRow extends Omit<FarmerContextRow, 'farmer_id'> {
    farmer_id: string | null;
    user_country: string | null;
    user_region: string | null;
    tenant_id: string | null;
    role: string;
}

interface MutableContextData {
    retrievalScope?: KnowledgeRetrievalScope;
    finalCrop?: string;
    finalCountry?: string;
    finalLocation?: string;
    finalRegion?: string;
    finalLat?: number;
    finalLng?: number;
}

const CROP_KEYWORDS = ['maize', 'cassava', 'beans', 'rice', 'banana', 'plantain', 'cocoa', 'coffee', 'yam', 'cowpea', 'soybean', 'groundnut', 'sorghum', 'millet', 'vegetables', 'tomato', 'potato', 'wheat', 'barley', 'oats', 'apples', 'cherries', 'blueberries'];

function assignUserRegion(userResult: { rows: UserRegionRow[] }, finalData: MutableContextData): void {
    if (userResult.rows[0]?.country) {
        finalData.finalCountry = userResult.rows[0].country;
    }
    if (userResult.rows.length > 0 && userResult.rows[0].region) {
        finalData.finalRegion = userResult.rows[0].region;
        finalData.finalLocation = userResult.rows[0].region;
    }
}

function assignFarmerData(farmersResult: { rows: FarmerContextRow[] }, finalData: MutableContextData): void {
    // An officer's first assigned farmer is not necessarily the subject of a query.
    if (farmersResult.rows.length !== 1) return;

    const firstFarmer = farmersResult.rows[0];
    if (!finalData.finalCrop) {
        const allCrops = farmersResult.rows.flatMap((f) => f.crops || []);
        if (allCrops.length > 0) {
            finalData.finalCrop = allCrops[0];
        }
    }
    // A farmer's own record says where they farm when their account has no country.
    if (!finalData.finalCountry && firstFarmer.country) finalData.finalCountry = firstFarmer.country;
    if (firstFarmer.location) finalData.finalLocation = firstFarmer.location;
    if (firstFarmer.region) finalData.finalRegion = firstFarmer.region;
    if (firstFarmer.location_lat !== null && firstFarmer.location_lng !== null) {
        const lat = parseFloat(String(firstFarmer.location_lat));
        const lng = parseFloat(String(firstFarmer.location_lng));
        if (Number.isFinite(lat) && Number.isFinite(lng)) {
            finalData.finalLat = lat;
            finalData.finalLng = lng;
        }
    }
}

async function fetchUserAndFarmerContext(userId: string, finalData: MutableContextData): Promise<void> {
    try {
        // One statement snapshot: profile location and retrieval scope cannot
        // come from different tenant/account states. Two matches are sufficient
        // to detect ambiguity; never silently choose the latest profile.
        const result = await query<ScopedContextRow>(
            `SELECT u.country AS user_country,u.region AS user_region,u.tenant_id,u.role,
                    f.id AS farmer_id,f.location,f.region,f.location_lat,f.location_lng,f.crops,f.country
               FROM users u LEFT JOIN LATERAL (
                 SELECT profile.id,profile.location,profile.region,profile.location_lat,profile.location_lng,profile.crops,profile.country
                   FROM farmers profile
                  WHERE u.role='farmer' AND profile.user_id=u.id AND ${reviewFarmerAccessSql('profile','u',true)}
                  ORDER BY profile.id LIMIT 2
               ) f ON true
              WHERE u.id=$1 AND u.is_active IS TRUE AND u.is_demo IS NOT TRUE`,
            [userId], { statementTimeoutMs: 2000 },
        );
        const account = result.rows[0];
        if (!account) return;
        const farmers = result.rows.filter((row): row is ScopedContextRow & { farmer_id: string } => row.farmer_id !== null);
        const farmerId = farmers.length === 1 ? farmers[0].farmer_id : null;
        finalData.retrievalScope = { tenantId: account.tenant_id, role: account.role, farmerId };
        assignUserRegion({ rows: [{ country: account.user_country, region: account.user_region }] }, finalData);
        assignFarmerData({ rows: farmers }, finalData);
    } catch (err) {
        logger.error('Error fetching context metadata for user/farmer:', err);
    }
}

export async function resolveUserContext(userId: string, queryText: string): Promise<UserLocation> {
    const finalData: MutableContextData = {
        finalCrop: CROP_KEYWORDS.find(c => queryText.toLowerCase().includes(c)),
        finalLocation: undefined,
        finalRegion: undefined,
        finalLat: undefined,
        finalLng: undefined
    };

    if (userId) {
        await fetchUserAndFarmerContext(userId, finalData);
    }
    return { crop: finalData.finalCrop, country: finalData.finalCountry, location: finalData.finalLocation, region: finalData.finalRegion, lat: finalData.finalLat, lng: finalData.finalLng, retrievalScope: finalData.retrievalScope };
}
