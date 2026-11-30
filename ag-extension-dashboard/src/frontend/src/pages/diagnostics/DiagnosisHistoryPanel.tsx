import { useEffect, useState } from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
import { AlertTriangle, ChevronRight, History, Loader2, Search } from 'lucide-react';
import { getDiagnosisHistory, type DiagnosisHistoryEntry } from '@/api/diseaseService';
import { useLanguage } from '@/lib/LanguageContext';
import { useHowSure } from '@/hooks/useHowSure';
import { cleanDiagnosisLabel, labelInSentence } from '@ag-extension/shared/api';
import { PANEL_HEADING } from './panelHeading';
import { formatWhen } from './formatWhen';

const SOURCE_LABEL: Record<string, { key: string; english: string }> = {
  ai_vision: { key: 'diag_history_photo_check', english: 'Photo check' },
  symptom_diagnosis: { key: 'diag_history_symptom_check', english: 'Symptom check' },
  video_call: { key: 'diag_history_video_check', english: 'Video call check' },
};

/** Waits for typing to pause before searching, so each key press is not a request. */
const SEARCH_PAUSE_MS = 300;
/** Entries per page; "Show older checks" asks for the next page. */
const PAGE_SIZE = 20;

/**
 * One past check, said the way the result screen says it: "Possible cassava mosaic disease",
 * how sure in words, the crop, and what kind of check it was.
 */
const HistoryRowContent = ({ entry }: { entry: DiagnosisHistoryEntry }) => {
  const { t } = useLanguage();
  const howSure = useHowSure();
  const crop = entry.crop && entry.crop !== 'unspecified' ? entry.crop : t('diag_history_no_crop', { defaultValue: 'Crop not recorded' });
  const known = entry.source ? SOURCE_LABEL[entry.source] : undefined;
  const source = known ? t(known.key, { defaultValue: known.english }) : entry.source?.replace(/_/g, ' ') ?? null;
  return (
    <>
      <span className="min-w-0 block">
        <span className="block text-sm font-medium text-slate-900 dark:text-theme-text-primary">
          {t('diag_possible', { defaultValue: 'Possible {disease}', disease: labelInSentence(cleanDiagnosisLabel(entry.diseaseLabel)) })}
        </span>
        <span className="block text-xs text-slate-600 dark:text-theme-text-muted mt-0.5">
          {[crop, entry.district, source].filter(Boolean).join(' · ')}
        </span>
      </span>
      <span className="text-end shrink-0 block">
        <span className="block text-xs text-slate-700 dark:text-theme-text-secondary">
          {entry.confidence === null ? t('diag_history_no_confidence', { defaultValue: 'How sure: not given' }) : howSure(entry.confidence)}
        </span>
        <span className="block text-xs text-slate-500 dark:text-theme-text-muted tabular-nums mt-0.5">{formatWhen(entry.createdAt)}</span>
        {!entry.hasResult && (
          <span className="block text-xs text-slate-500 dark:text-theme-text-muted mt-0.5">{t('diag_history_summary_only', { defaultValue: 'Summary only' })}</span>
        )}
      </span>
    </>
  );
};

const ROW = 'py-3 flex items-start justify-between gap-4';

/**
 * The caller's own diagnosis history: what was concluded, on which crop, and with what match
 * strength, searchable by problem, crop or district. Rows are written server-side on every
 * diagnosis; a photo check whose full result was saved opens again through onOpen.
 */
export function DiagnosisHistoryPanel({ onOpen, openedId }: { onOpen?: (entry: DiagnosisHistoryEntry) => void; openedId?: string | null } = {}) {
  const { t } = useLanguage();
  const [typed, setTyped] = useState('');
  const [search, setSearch] = useState('');
  useEffect(() => {
    const timer = window.setTimeout(() => setSearch(typed.trim()), SEARCH_PAUSE_MS);
    return () => window.clearTimeout(timer);
  }, [typed]);

  const { data, isLoading, isError, refetch, fetchNextPage, hasNextPage, isFetchingNextPage } = useInfiniteQuery({
    queryKey: ['ai', 'diseases', 'history', search],
    initialPageParam: 0,
    queryFn: async ({ pageParam }) => {
      const res = await getDiagnosisHistory(PAGE_SIZE, undefined, search || undefined, pageParam);
      return res.success ? res.data : { items: [], limit: PAGE_SIZE, offset: pageParam };
    },
    // A full page may have more after it; a short one is the last.
    getNextPageParam: last => (last.items.length >= last.limit ? last.offset + last.limit : undefined),
  });
  const entries = data?.pages.flatMap(page => page.items);

  return (
    <section className="p-5 rounded-lg bg-white dark:bg-white/[0.03] border border-slate-900/[0.08] dark:border-white/[0.08] space-y-3">
      <h2 className={`${PANEL_HEADING} flex items-center gap-2`}>
        <History className="w-4 h-4 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
        {t('ui_diagnosis_history_panel_your_recent_diagnoses')}
      </h2>

      <label className="relative block">
        <span className="sr-only">{t('diag_history_search_label', { defaultValue: 'Search your diagnoses' })}</span>
        <Search className="w-4 h-4 absolute start-3 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" aria-hidden="true" />
        <input
          type="search"
          value={typed}
          onChange={e => setTyped(e.target.value)}
          placeholder={t('diag_history_search_placeholder', { defaultValue: 'Problem, crop or district' })}
          className="w-full h-10 ps-9 pe-3 rounded-md text-sm bg-white dark:bg-theme-bg-primary border border-slate-900/[0.12] dark:border-white/[0.12] text-slate-900 dark:text-theme-text-primary placeholder:text-slate-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500"
        />
      </label>

      {isLoading ? (
        <div className="py-8 flex justify-center">
          <Loader2 className="w-5 h-5 animate-spin text-slate-500" aria-label={t('loading', { defaultValue: 'Loading' })} />
        </div>
      ) : isError ? (
        <div className="py-6 text-center space-y-2">
          <p className="text-sm text-rose-700 dark:text-rose-300 flex items-center justify-center gap-1.5">
            <AlertTriangle className="w-4 h-4" aria-hidden="true" />
            {t('ui_diagnosis_history_panel_diagnosis_history_could_not_be_loade')}
          </p>
          <button
            type="button"
            onClick={() => void refetch()}
            className="text-sm font-medium text-emerald-700 dark:text-emerald-400 hover:underline"
          >
            {t('ui_diagnosis_history_panel_try_again')}
          </button>
        </div>
      ) : !entries?.length ? (
        <p className="py-6 text-sm text-slate-600 dark:text-theme-text-muted">
          {search
            ? t('diag_history_no_match', { defaultValue: 'No diagnoses match “{search}”.', search })
            : t('ui_diagnosis_history_panel_no_diagnoses_recorded_yet_a_symptom')}
        </p>
      ) : (
        <ul className="divide-y divide-slate-900/[0.06] dark:divide-white/[0.08] max-h-[28rem] overflow-y-auto -mx-2 px-2">
          {entries.map(entry => (
            <li key={entry.id}>
              {onOpen && entry.hasResult ? (
                <button
                  type="button"
                  onClick={() => onOpen(entry)}
                  aria-current={openedId === entry.id ? 'true' : undefined}
                  className={`${ROW} w-full text-start -mx-2 px-2 rounded-md hover:bg-slate-900/[0.04] dark:hover:bg-white/[0.05] aria-[current=true]:bg-emerald-500/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500`}
                >
                  <HistoryRowContent entry={entry} />
                  <ChevronRight className="w-4 h-4 shrink-0 self-center text-slate-400 rtl:rotate-180" aria-hidden="true" />
                </button>
              ) : (
                <div className={ROW}>
                  <HistoryRowContent entry={entry} />
                </div>
              )}
            </li>
          ))}
        </ul>
      )}

      {hasNextPage && !isError && (
        <button
          type="button"
          onClick={() => void fetchNextPage()}
          disabled={isFetchingNextPage}
          className="w-full h-9 inline-flex items-center justify-center gap-2 rounded-md text-sm font-medium text-emerald-700 dark:text-emerald-400 hover:bg-emerald-500/10 disabled:opacity-60 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500"
        >
          {isFetchingNextPage && <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />}
          {t('diag_history_show_more', { defaultValue: 'Show older checks' })}
        </button>
      )}
    </section>
  );
}
