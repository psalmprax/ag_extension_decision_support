/**
 * The one rule for a usable farm position, wherever one is written or read: a latitude within ±90
 * and a longitude within ±180. Anything else (a typo, swapped fields) is not a position, and the
 * farm map counts that farmer as having none rather than drawing them in the wrong place.
 */
export const LATITUDE_LIMIT = 90;
export const LONGITUDE_LIMIT = 180;

/** Whether both values are numbers within range. */
export function isPosition(lat: number | null | undefined, lng: number | null | undefined): boolean {
    return typeof lat === 'number' && typeof lng === 'number' && Number.isFinite(lat) && Number.isFinite(lng)
        && Math.abs(lat) <= LATITUDE_LIMIT && Math.abs(lng) <= LONGITUDE_LIMIT;
}

/** SQL: the farmer (by alias) has a usable saved position. NULL (unknown) when a value is missing. */
export function hasPositionSql(alias: string): string {
    return `(${alias}.location_lat BETWEEN -${LATITUDE_LIMIT} AND ${LATITUDE_LIMIT} AND ${alias}.location_lng BETWEEN -${LONGITUDE_LIMIT} AND ${LONGITUDE_LIMIT})`;
}
