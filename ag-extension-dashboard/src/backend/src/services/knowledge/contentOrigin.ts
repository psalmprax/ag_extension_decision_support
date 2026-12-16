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

/** Hash the complete grounding-relevant article row in the retrieval statement's snapshot.
 * JSON array boundaries preserve nulls, field order and array element boundaries.
 * Uses PostgreSQL's built-in SHA-256 (no extension dependency).
 */
export function articleRevisionColumn(table = 'knowledge_articles'): string {
    return `encode(sha256(convert_to(jsonb_build_array(
        ${table}.id,${table}.title,${table}.content,${table}.category,
        ${table}.crops,${table}.tags,${table}.regions,${table}.source,
        ${table}.source_url,${table}.content_type,${table}.content_origin
    )::text,'UTF8')),'hex') AS article_revision`;
}

export async function getCurrentArticleRevisions(articleIds: string[]): Promise<Map<string, string>> {
    if (!articleIds.length) return new Map();
    const { rows } = await query<{ id: string; article_revision: string }>(
        `SELECT id, ${articleRevisionColumn()} FROM knowledge_articles WHERE id = ANY($1::uuid[])`,
        [articleIds], { statementTimeoutMs: 1500 },
    );
    return new Map(rows.map(row => [row.id, row.article_revision]));
}

/**
 * Record an article's origin when the app creates it. Written with the article, not with its
 * embedding: an article saved while no embedding provider answers is indexed later by the backfill.
 */
export async function recordContentOrigin(articleId: string, origin: ContentOrigin): Promise<void> {
    await query('UPDATE knowledge_articles SET content_origin = $2 WHERE id = $1', [articleId, origin]);
}

/**
 * Which of these articles are partner recordings, each with whether it may ground an answer for
 * `tenantId`: approved, still licensed, and granted to that organisation (false when the
 * organisation is unknown). Articles absent from the map are not partner recordings. The licence is
 * checked here too, not only through the article's label: a cached source keeps the label it had.
 */
export async function partnerRecordingAccess(articleIds: string[], tenantId: string | null | undefined): Promise<Map<string, boolean>> {
    if (!articleIds.length) return new Map();
    const { rows } = await query<{ id: string; granted: boolean }>(
        `SELECT r.knowledge_article_id AS id,
                (r.review_status = 'approved'
                 AND (r.licence_expires_at IS NULL OR r.licence_expires_at > NOW())
                 AND EXISTS (SELECT 1 FROM content_partner_grants g
                              WHERE g.partner_id = r.partner_id AND g.tenant_id = $2::uuid)) AS granted
           FROM partner_recordings r
          WHERE r.knowledge_article_id = ANY($1::uuid[])`,
        [articleIds, tenantId ?? null],
    );
    return new Map(rows.map(row => [row.id, row.granted === true]));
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

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Article ids a partner-recording lookup can take: knowledge_articles ids are UUIDs. */
export const isArticleId = (id: string) => UUID.test(id);

/**
 * Partner recordings among these articles that an organisation may not read: not approved, past
 * their licence, or from a partner that has not granted its library to it. With no organisation
 * (a commercial API client, an account outside any organisation) every partner recording is hidden.
 */
export async function partnerRecordingsHiddenFrom(articleIds: string[], tenantId: string | null | undefined): Promise<Set<string>> {
    const ids = [...new Set(articleIds.filter(isArticleId))];
    if (!ids.length) return new Set();
    const { rows } = await query<{ id: string }>(
        `SELECT r.knowledge_article_id AS id
           FROM partner_recordings r
          WHERE r.knowledge_article_id = ANY($1::uuid[])
            AND NOT (r.review_status = 'approved'
                     AND (r.licence_expires_at IS NULL OR r.licence_expires_at > NOW())
                     AND EXISTS (SELECT 1 FROM content_partner_grants g
                                  WHERE g.partner_id = r.partner_id AND g.tenant_id = $2::uuid))`,
        [ids, tenantId ?? null],
    );
    return new Set(rows.map(row => row.id));
}
