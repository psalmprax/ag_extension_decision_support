import { useCallback, useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Textarea } from '@/components/ui/Textarea';
import { appLocale } from '@/lib/appLocale';
import { useLanguage } from '@/lib/LanguageContext';
import { listArticleOwnership, setArticleOwnership, type ArticleOwnership } from './guidesApi';

const MUTED = 'text-xs text-slate-600 dark:text-theme-text-muted';

/** The reason form for one change: kept in the audit log, at least 20 characters. */
function ReasonForm({ article, onDone, onCancel }: { article: ArticleOwnership; onDone: () => void; onCancel: () => void }) {
  const { t } = useLanguage();
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const makingOurs = !article.ours;
  const action = makingOurs
    ? t('kb_ownership_mark_ours', { defaultValue: 'Mark as our own text' })
    : t('kb_ownership_mark_not_ours', { defaultValue: 'Not our text' });
  const save = async () => {
    setSaving(true);
    try {
      await setArticleOwnership(article.id, makingOurs, reason.trim());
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
      <label htmlFor={id} className="block text-sm font-medium text-slate-800 dark:text-theme-text-primary">
        {makingOurs
          ? t('kb_ownership_reason_ours', { defaultValue: 'How do you know your organisation wrote it?' })
          : t('kb_ownership_reason_not_ours', { defaultValue: 'Why is it not your organisation’s text?' })}
      </label>
      <Textarea id={id} rows={2} value={reason} onChange={event => setReason(event.target.value)} maxLength={1000} required />
      <p className={MUTED}>{t('kb_ownership_reason_hint', { defaultValue: 'At least 20 characters. Kept in the audit log.' })}</p>
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={saving || reason.trim().length < 20}>{action}</Button>
        <Button type="button" size="sm" variant="secondary" onClick={onCancel}>{t('common_cancel', { defaultValue: 'Cancel' })}</Button>
      </div>
    </form>
  );
}

/**
 * System administrator: whose text each guide in use is. A guide the organisation wrote answers
 * questions once marked as its own; another publisher's text waits for that publisher's rights.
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

  const changed = (article: ArticleOwnership) => {
    setEditing(null);
    setArticles(current => (current ?? []).map(item => item.id === article.id ? { ...item, ours: !item.ours } : item));
    toast.success(article.ours
      ? t('kb_ownership_now_not_ours', { defaultValue: 'Marked as another publisher’s text. It answers questions only once that publisher’s rights are recorded.' })
      : t('kb_ownership_now_ours', { defaultValue: 'Marked as your organisation’s own text. It can now answer questions.' }));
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
                </div>
                {editing !== article.id && (
                  <Button size="sm" variant="secondary" className="shrink-0" onClick={() => setEditing(article.id)}>
                    {article.ours
                      ? t('kb_ownership_mark_not_ours', { defaultValue: 'Not our text' })
                      : t('kb_ownership_mark_ours', { defaultValue: 'Mark as our own text' })}
                  </Button>
                )}
              </div>
              {editing === article.id && <ReasonForm article={article} onDone={() => changed(article)} onCancel={() => setEditing(null)} />}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
