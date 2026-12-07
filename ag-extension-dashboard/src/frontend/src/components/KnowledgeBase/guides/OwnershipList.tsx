import { useCallback, useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Textarea } from '@/components/ui/Textarea';
import { appLocale } from '@/lib/appLocale';
import { useLanguage } from '@/lib/LanguageContext';
import { listArticleOwnership, setArticleOwnership, type ArticleOwnership } from './guidesApi';

const MUTED = 'text-xs text-slate-600 dark:text-theme-text-muted';
const NOTE = 'text-sm text-amber-800 dark:text-amber-300';
type Translate = ReturnType<typeof useLanguage>['t'];

/** Whether the answers use the guide now, and why, as the answers themselves decide it. */
function answerUse(article: Pick<ArticleOwnership, 'basis' | 'publisher'>, t: Translate): string {
  switch (article.basis) {
    case 'own_text': return t('kb_ownership_used_own', { defaultValue: 'Allowed in answers, as your own text' });
    case 'internal_source': return t('kb_ownership_used_internal', { defaultValue: 'Allowed in answers: written in the app' });
    case 'publisher_rights': return t('kb_ownership_used_rights', { defaultValue: 'Allowed in answers: the rights of its publisher ({publisher}) are recorded', publisher: article.publisher ?? '' });
    case 'no_rights': return t('kb_ownership_unused_rights', { defaultValue: 'Not allowed in answers: no rights are recorded for its publisher ({publisher})', publisher: article.publisher ?? '' });
    default: return t('kb_ownership_unused_unknown', { defaultValue: 'Not allowed in answers: its source is not known' });
  }
}

/** The reason form for one change: kept in the audit log, at least 20 characters. */
function ReasonForm({ article, onDone, onCancel }: { article: ArticleOwnership; onDone: () => void; onCancel: () => void }) {
  const { t } = useLanguage();
  const [reason, setReason] = useState('');
  const [notPublishers, setNotPublishers] = useState(false);
  const [saving, setSaving] = useState(false);
  const makingOurs = !article.ours;
  const publisherSite = makingOurs ? article.knownPublisherHost : null;
  const action = makingOurs
    ? t('kb_ownership_mark_ours', { defaultValue: 'Mark as our own text' })
    : t('kb_ownership_mark_not_ours', { defaultValue: 'Not our text' });
  const save = async () => {
    setSaving(true);
    try {
      await setArticleOwnership(article.id, makingOurs, reason.trim(), Boolean(publisherSite) && notPublishers);
      onDone();
    } catch {
      toast.error(t('kb_ownership_failed', { defaultValue: 'Could not save that. Try again.' }));
    } finally {
      setSaving(false);
    }
  };
  const id = `ownership-reason-${article.id}`;
  return (
    <form aria-label={t('kb_ownership_reason_form', { defaultValue: 'Whose text: {title}', title: article.title })} className="space-y-2 pt-2"
      onSubmit={event => { event.preventDefault(); void save(); }}>
      {publisherSite && (
        <label className="flex items-start gap-2 text-sm text-slate-800 dark:text-theme-text-primary">
          <input type="checkbox" className="mt-1" checked={notPublishers} onChange={event => setNotPublishers(event.target.checked)} />
          <span>{t('kb_ownership_not_publishers', { defaultValue: 'This came from {site}. My organisation wrote it, not {site}.', site: publisherSite })}</span>
        </label>
      )}
      {!makingOurs && article.usedIfNotOurs && (
        <p role="note" className={NOTE}>
          {t('kb_ownership_still_used', { defaultValue: 'It will still be allowed in answers: it was written in the app, or its publisher’s rights are recorded.' })}
        </p>
      )}
      <label htmlFor={id} className="block text-sm font-medium text-slate-800 dark:text-theme-text-primary">
        {makingOurs
          ? t('kb_ownership_reason_ours', { defaultValue: 'How do you know your organisation wrote it?' })
          : t('kb_ownership_reason_not_ours', { defaultValue: 'Why is it not your organisation’s text?' })}
      </label>
      <Textarea id={id} rows={2} value={reason} onChange={event => setReason(event.target.value)} maxLength={1000} required />
      <p className={MUTED}>{t('kb_ownership_reason_hint', { defaultValue: 'At least 20 characters. Kept in the audit log.' })}</p>
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={saving || reason.trim().length < 20 || (Boolean(publisherSite) && !notPublishers)}>{action}</Button>
        <Button type="button" size="sm" variant="secondary" onClick={onCancel}>{t('common_cancel', { defaultValue: 'Cancel' })}</Button>
      </div>
    </form>
  );
}

/**
 * System administrator: whose text each guide in use is, and whether the answers use it. A guide the
 * organisation wrote answers questions once marked as its own; another publisher's text waits for
 * that publisher's rights.
 */
export function OwnershipList({ refreshKey }: { refreshKey: number }) {
  const { t } = useLanguage();
  const [title, setTitle] = useState('');
  const [articles, setArticles] = useState<ArticleOwnership[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);

  const load = useCallback(async (search: string) => {
    try {
      setArticles(await listArticleOwnership(search));
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, []);
  useEffect(() => {
    const timer = setTimeout(() => { void load(title.trim()); }, 300);
    return () => clearTimeout(timer);
  }, [load, title, refreshKey]);

  const changed = async (article: ArticleOwnership) => {
    setEditing(null);
    toast.success(article.ours
      ? t('kb_ownership_now_not_ours', { defaultValue: 'Marked as another publisher’s text. It answers questions only once that publisher’s rights are recorded.' })
      : t('kb_ownership_now_ours', { defaultValue: 'Marked as your organisation’s own text. It can now answer questions.' }));
    // The answers' decision comes from the server again, not from a guess here.
    await load(title.trim());
  };

  return (
    <div className="space-y-3">
      <p className="text-sm text-slate-600 dark:text-theme-text-secondary">
        {t('kb_ownership_intro', { defaultValue: 'An approved guide answers questions only when it is your organisation’s own text, or its publisher’s rights are recorded under Data sources. Mark the guides your organisation wrote.' })}
      </p>
      <div className="max-w-sm">
        <label htmlFor="ownership-search" className="block text-sm font-medium text-slate-800 dark:text-theme-text-primary mb-1">
          {t('kb_ownership_search', { defaultValue: 'Find a guide by title' })}
        </label>
        <Input id="ownership-search" value={title} onChange={event => setTitle(event.target.value)} maxLength={120} />
      </div>
      {failed && <p role="alert" className="text-sm text-red-700 dark:text-red-300">{t('kb_ownership_list_failed', { defaultValue: 'Could not load the guides.' })}</p>}
      {!failed && !articles && <p className={MUTED}>{t('common_loading', { defaultValue: 'Loading…' })}</p>}
      {articles && articles.length === 0 && <p className={MUTED}>{t('kb_ownership_none', { defaultValue: 'No guide in use matches.' })}</p>}
      {articles && articles.length > 0 && (
        <ul aria-label={t('kb_ownership_list', { defaultValue: 'Guides in use' })} className="divide-y divide-slate-900/[0.08] dark:divide-white/[0.08]">
          {articles.map(article => (
            <li key={article.id} className="py-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-sm font-medium text-slate-900 dark:text-theme-text-primary truncate">{article.title}</p>
                  <p className={MUTED}>
                    {article.ours
                      ? t('kb_ownership_ours', { defaultValue: 'Your organisation’s own text' })
                      : t('kb_ownership_not_ours', { defaultValue: 'Another publisher’s text' })}
                    {', '}{new Date(article.updatedAt).toLocaleDateString(appLocale())}
                  </p>
                  <p className={MUTED}>{answerUse(article, t)}</p>
                </div>
                {editing !== article.id && (
                  <Button size="sm" variant="secondary" className="shrink-0" onClick={() => setEditing(article.id)}>
                    {article.ours
                      ? t('kb_ownership_mark_not_ours', { defaultValue: 'Not our text' })
                      : t('kb_ownership_mark_ours', { defaultValue: 'Mark as our own text' })}
                  </Button>
                )}
              </div>
              {editing === article.id && <ReasonForm article={article} onDone={() => void changed(article)} onCancel={() => setEditing(null)} />}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
