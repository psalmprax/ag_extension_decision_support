import { query, getPool } from './databaseService';
import { logger } from '../utils/logger';
import { farmerScopeSql, type ScopePrincipal } from '@/services/access/farmerScope';
import { alertScopeSql, ALERT_IN_FORCE } from '@/services/access/alertScope';

export interface MapFeature {
    id: string;
    type: 'farmer' | 'visit' | 'alert';
    coordinates: [number, number]; // [lat, lng]
    properties: {
        name: string;
        region: string;
        village: string;
        crops?: string[];
        status?: string;
        severity?: 'low' | 'medium' | 'high';
    };
}

interface FarmPointRow {
    id: string;
    first_name: string;
    last_name: string;
    region: string;
    village: string;
    crops: string[];
    lat: string | number;
    lng: string | number;
}

interface AlertRow {
    id: string;
    title: string;
    location: string;
    severity: string;
}

const SEVERITIES: ReadonlyArray<NonNullable<MapFeature['properties']['severity']>> = ['low', 'medium', 'high'];
const severityOf = (value: string) => SEVERITIES.find(level => level === value?.toLowerCase());

/** Farms and alerts in force, only those the viewer may see, for the map. */
export const getMapData = async (viewer: ScopePrincipal): Promise<MapFeature[]> => {
    try {
        const pool = getPool();
        if (!pool) return [];

        // Fetch farmers with real coordinates
        const scope = await farmerScopeSql(viewer, 'f');
        const farmersResult = await query<FarmPointRow>(`
            SELECT f.id, f.first_name, f.last_name, f.region, f.village, f.crops,
                   f.location_lat as lat, f.location_lng as lng
            FROM farmers f
            WHERE f.location_lat IS NOT NULL AND f.location_lng IS NOT NULL AND ${scope.sql}
            LIMIT 200
        `, scope.params);

        // The alerts the viewer may see, by the alerts list's rule (none for staff with no organisation).
        const alertScope = await alertScopeSql(viewer);
        const alertsResult = alertScope
            ? await query<AlertRow>(`
                SELECT id, title, type, location, severity
                FROM alerts
                WHERE ${ALERT_IN_FORCE}${alertScope.clause}
            `, alertScope.params)
            : { rows: [] as AlertRow[] };

        // Map farmers
        const features: MapFeature[] = farmersResult.rows.map(f => ({
            id: f.id,
            type: 'farmer',
            coordinates: [Number(f.lat), Number(f.lng)],
            properties: {
                name: `${f.first_name} ${f.last_name}`,
                region: f.region,
                village: f.village,
                crops: f.crops,
                status: 'active'
            }
        }));

        // Map alerts (using simple geocoding or specific alert coordinates)
        const regionCoords: Record<string, [number, number]> = {
            'Central Region': [-0.4167, 36.9500],
            'Rift Valley': [-0.2833, 36.0667],
            'Coast Region': [-4.0500, 39.6667],
            'Nairobi': [-1.2863, 36.8172],
            'Western': [0.2833, 34.7500],
            'Eastern': [-0.5833, 37.5000],
            'Nyanza': [-0.1000, 34.7500],
            'North Eastern': [0.3500, 40.1667]
        };

        alertsResult.rows.forEach(a => {
            // An alert for a place without known coordinates is left off the map: it used to be
            // drawn in Nairobi, wherever it was.
            const coords = regionCoords[a.location];
            if (!coords) return;
            features.push({
                id: a.id,
                type: 'alert',
                coordinates: coords,
                properties: {
                    name: a.title,
                    region: a.location,
                    village: '',
                    severity: severityOf(a.severity)
                }
            });
        });

        return features;
    } catch (error) {
        logger.error('Error fetching map data:', error);
        return [];
    }
};
