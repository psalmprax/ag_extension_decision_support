import { useLanguage } from '@/lib/LanguageContext';

export function WorkflowRecoveryNotice({ conflict, reviewing, onReview, onStartFresh }: {
  conflict: boolean;
  reviewing: boolean;
  onReview: () => void;
  onStartFresh: () => void;
}) {
  const { t } = useLanguage();
  return (
    <div role="status" className="border-b border-slate-900/[0.08] dark:border-white/[0.08] px-4 py-3 space-y-2 text-sm">
      <p>{reviewing
        ? t('advisory_write_reviewing', { defaultValue: 'Select a saved protocol to continue. Export your current edits first if you need to keep them.' })
        : conflict
          ? t('advisory_write_conflict', { defaultValue: 'The request conflicts with a saved revision or is no longer available. Export your edits and review saved protocols before continuing.' })
          : t('advisory_write_uncertain', { defaultValue: 'The last request was not confirmed. Retry the same action without changing its content, or export your edits and review saved protocols.' })}</p>
      {reviewing && <button type="button" onClick={onStartFresh} className="text-sm underline">
        {t('advisory_write_start_fresh', { defaultValue: 'Discard current edits and start a new protocol' })}
      </button>}
      {!reviewing && <button type="button" onClick={onReview} className="text-sm underline">
        {t('advisory_write_review_saved', { defaultValue: 'Review saved protocols' })}
      </button>}
    </div>
  );
}
