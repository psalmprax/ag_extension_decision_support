import { query } from '@/services/databaseService';

/**
 * Who holds the rights to an article's text, recorded in knowledge_articles.content_origin by the
 * app's own writers only:
 * - organisation: written in the knowledge editor or advice two staff approved;
 * - partner_recording: a partner's recording, approved under the partner's licence.
 * No origin means a third party's text (crawled, synced, seeded or curated from the web): it may
 * ground answers only once that publisher's rights are recorded (knowledge/advisoryPolicy).
 */
export type ContentOrigin = 'organisation' | 'partner_recording';

const RIGHTS_HELD: ReadonlySet<string> = new Set<ContentOrigin>(['organisation', 'partner_recording']);

export function isRightsHeldOrigin(value: unknown): value is ContentOrigin {
    return typeof value === 'string' && RIGHTS_HELD.has(value);
}

/**
 * content_origin as it stands now, for the search legs to select: a partner recording holds only while
 * it is approved and its licence has not expired. `table` names the knowledge_articles row (its alias).
 */
export function currentContentOriginColumn(table = 'knowledge_articles'): string {
    return `CASE WHEN ${table}.content_origin = 'partner_recording' AND NOT EXISTS (
                SELECT 1 FROM partner_recordings licensed
                 WHERE licensed.knowledge_article_id = ${table}.id AND licensed.review_status = 'approved'
                   AND (licensed.licence_expires_at IS NULL OR licensed.licence_expires_at > NOW()))
            THEN NULL ELSE ${table}.content_origin END AS content_origin`;
}

/**
 * Record an article's origin when the app creates it. Written with the article, not with its
 * embedding: an article saved while no embedding provider answers is indexed later by the backfill.
 */
export async function recordContentOrigin(articleId: string, origin: ContentOrigin): Promise<void> {
    await query('UPDATE knowledge_articles SET content_origin = $2 WHERE id = $1', [articleId, origin]);
}

/**
 * Of these partner-recording articles, the ones whose partner has granted its library to this
 * organisation (content_partner_grants). Approval and licence expiry are checked where the origin is
 * read (currentContentOriginColumn); a recording licensed to one organisation does not answer another's.
 */
export async function partnerRecordingsGrantedTo(articleIds: string[], tenantId: string | null | undefined): Promise<Set<string>> {
    if (!articleIds.length || !tenantId) return new Set();
    const { rows } = await query<{ id: string }>(
        `SELECT r.knowledge_article_id AS id
           FROM partner_recordings r
           JOIN content_partner_grants g ON g.partner_id = r.partner_id AND g.tenant_id = $2
          WHERE r.knowledge_article_id = ANY($1::uuid[])`,
        [articleIds, tenantId],
    );
    return new Set(rows.map(row => row.id));
}

export async function getCurrentContentOrigins(articleIds: string[]): Promise<Map<string, ContentOrigin | null>> {
    if (!articleIds.length) return new Map();
    const { rows } = await query<{ id: string; content_origin: string | null }>(
        `SELECT id, ${currentContentOriginColumn()} FROM knowledge_articles WHERE id = ANY($1::uuid[])`,
        [articleIds],
    );
    return new Map(rows.map(row => [
        row.id,
        isRightsHeldOrigin(row.content_origin) ? row.content_origin : null,
    ]));
}
