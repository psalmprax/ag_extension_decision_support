import { createFarmerSchema, updateFarmerSchema } from '@/utils/schemas';
import { hasPositionSql, isPosition } from '@/utils/coordinates';

/**
 * One rule for a usable farm position (utils/coordinates), wherever a position is written or read:
 * latitude within ±90 and longitude within ±180. Values outside it are refused when written, and
 * the farm map counts such a farmer as having no saved location rather than drawing them anywhere.
 */
const newFarmer = (position: { locationLat?: number; locationLng?: number }) => ({
    body: { firstName: 'Mary', lastName: 'Wanjiku', region: 'Rift Valley', village: 'Njoro', farmSize: 1, crops: ['maize'], ...position },
});

describe('a farm position', () => {
    it.each([
        [-0.2833, 36.0667, true],
        [90, 180, true],
        [-90, -180, true],
        [95, 36, false],
        [-0.28, 200, false],
        [Number.NaN, 36, false],
        [null, 36, false],
    ])('reads %s, %s as a position: %s', (lat, lng, expected) => {
        expect(isPosition(lat, lng)).toBe(expected);
    });

    it('is refused out of range when a farmer is registered or edited', () => {
        expect(createFarmerSchema.safeParse(newFarmer({ locationLat: -0.2833, locationLng: 36.0667 })).success).toBe(true);
        expect(createFarmerSchema.safeParse(newFarmer({ locationLat: 95, locationLng: 36 })).success).toBe(false);
        expect(createFarmerSchema.safeParse(newFarmer({ locationLat: -0.28, locationLng: 200 })).success).toBe(false);
        expect(updateFarmerSchema.safeParse({ body: { locationLat: -0.2833, locationLng: 36.0667 } }).success).toBe(true);
        expect(updateFarmerSchema.safeParse({ body: { locationLat: -91 } }).success).toBe(false);
        expect(updateFarmerSchema.safeParse({ body: { locationLng: 181 } }).success).toBe(false);
    });

    it('is checked in SQL with the same limits', () => {
        expect(hasPositionSql('f')).toBe('(f.location_lat BETWEEN -90 AND 90 AND f.location_lng BETWEEN -180 AND 180)');
    });
});
