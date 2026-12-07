/**
 * Who may read a partner's recordings on the Knowledge pages and through the API: an organisation
 * the partner granted its library to, while the recording is approved and licensed.
 */
import { getPrincipalTenantId } from '@/services/dataGovernanceService';
import { isArticleId, partnerRecordingsHiddenFrom } from './contentOrigin';

type Article = { id?: unknown; articleId?: unknown };

const articleIdOf = (item: Article) => String(item.articleId ?? item.id ?? '');

export interface Reader { userId?: string; role?: string; isDemo?: boolean }

/**
 * The items this reader may read (no reader: none of the partner recordings). A system
 * administrator reads every partner's recordings, as on the partner pages, to correct them; the
 * demo administrator, whose password is public, does not.
 */
export async function readableByUser<T extends Article>(items: T[], reader: Reader | undefined): Promise<T[]> {
    if (reader?.role === 'admin' && !reader.isDemo) return items;
    // Only knowledge articles can be partner recordings: nothing to look up otherwise.
    if (!items.some(item => isArticleId(articleIdOf(item)))) return items;
    const tenantId = reader?.userId ? await getPrincipalTenantId(reader.userId) : null;
    return readableByOrganisation(items, tenantId);
}

export async function readableByOrganisation<T extends Article>(items: T[], tenantId: string | null): Promise<T[]> {
    if (!items.length) return items;
    const hidden = await partnerRecordingsHiddenFrom(items.map(articleIdOf), tenantId);
    return hidden.size ? items.filter(item => !hidden.has(articleIdOf(item))) : items;
}
