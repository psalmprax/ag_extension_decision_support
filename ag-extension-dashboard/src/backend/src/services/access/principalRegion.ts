import { query } from '@/services/databaseService';

/**
 * Resolve a user's region. The JWT does not carry `region`, so it is loaded
 * from the DB on demand; callers may pass it in to skip the lookup.
 */
export async function resolvePrincipalRegion(userId: string): Promise<string | null> {
  const { rows } = await query<{ region: string | null }>(
    'SELECT region FROM users WHERE id = $1',
    [userId]
  );
  return rows[0]?.region ?? null;
}
