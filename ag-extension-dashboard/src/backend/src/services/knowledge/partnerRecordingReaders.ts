/**
 * Who may read a partner's recordings on the Knowledge pages and through the API: an organisation
 * the partner granted its library to, while the recording is approved and licensed.
 */
import { getPrincipalTenantId } from '@/services/dataGovernanceService';
import { isArticleId, partnerRecordingsHiddenFrom } from './contentOrigin';

type Article = { id?: unknown; articleId?: unknown };

const articleIdOf = (item: Article) => String(item.articleId ?? item.id ?? '');

/** The items this user may read (no user: none of the partner recordings). */
export async function readableByUser<T extends Article>(items: T[], userId: string | undefined): Promise<T[]> {
    // Only knowledge articles can be partner recordings: nothing to look up otherwise.
    if (!items.some(item => isArticleId(articleIdOf(item)))) return items;
    const tenantId = userId ? await getPrincipalTenantId(userId) : null;
    return readableByOrganisation(items, tenantId);
}

export async function readableByOrganisation<T extends Article>(items: T[], tenantId: string | null): Promise<T[]> {
    if (!items.length) return items;
    const hidden = await partnerRecordingsHiddenFrom(items.map(articleIdOf), tenantId);
    return hidden.size ? items.filter(item => !hidden.has(articleIdOf(item))) : items;
}
