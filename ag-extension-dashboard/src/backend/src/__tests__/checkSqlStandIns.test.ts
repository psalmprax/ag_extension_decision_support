// The SQL check fills a statement's ${…} holes with stand-ins that fit where each hole sits, so
// more statements are prepared against the schema instead of being skipped.
import { fill, standInChoices, standInsFor } from '@/utils/sqlStandIns';

describe('stand-ins for the holes in a SQL statement', () => {
    it('fit the place: a parameter number, a day count, a condition, a limit, a bracketed expression', () => {
        expect(standInsFor('WHERE id = $', '')[0]).toBe('1');
        expect(standInsFor("NOW() - INTERVAL '", " days'")[0]).toBe('30');
        expect(standInsFor('WHERE a = 1 AND ', '')[0]).toBe('TRUE');
        expect(standInsFor('LIMIT ', '')[0]).toBe('1');
        expect(standInsFor('1 - (', ') AS score')[0]).toBe('0');
    });

    it('never stand in for a table name, so such a statement stays skipped', () => {
        expect(standInsFor('SELECT * FROM ', ' WHERE id = $1')).toEqual([]);
        expect(standInChoices(['SELECT * FROM ', ' WHERE id = $1'])).toEqual([]);
    });

    it('keep the old neutral stand-ins after the fitting ones, so nothing prepared before is skipped now', () => {
        expect(standInsFor('WHERE ', '')).toEqual(expect.arrayContaining(['', 'NULL', '1', "'x'"]));
    });

    it('join without spaces where a space would split a token', () => {
        expect(fill(['LIMIT $', ' OFFSET $', ''], ['2', '3'])).toBe('LIMIT $2 OFFSET $3');
        expect(fill(['SELECT a.', ' FROM t a'], ['id'])).toBe('SELECT a.id FROM t a');
        expect(fill(['SELECT ', '::text'], ['1'])).toBe('SELECT 1::text');
        expect(fill(['WHERE ', ' ORDER BY 1'], ['TRUE'])).toBe('WHERE  TRUE  ORDER BY 1');
    });

    it('try at most 256 combinations', () => {
        const parts = ['SELECT 1 WHERE ', ...Array.from({ length: 12 }, () => ' AND ')];
        expect(standInChoices(parts).length).toBe(256);
    });
});
