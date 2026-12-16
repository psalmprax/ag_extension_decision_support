import { AlertCircle, X } from 'lucide-react';
import { useLanguage } from '@/lib/LanguageContext';

export function WorkflowFeedback({ saveSuccess, status, errorMsg, onDismiss }: {
  saveSuccess: boolean; status: 'draft' | 'published'; errorMsg: string; onDismiss: () => void;
}) {
  const { t } = useLanguage();
  return (<>
      {saveSuccess && (
        <div className="bg-slate-50 dark:bg-white/[0.04] border-b border-emerald-500/30 px-6 py-2 flex items-center justify-between text-sm text-emerald-800 dark:text-emerald-200">
          <span role="status">
            {status === 'published'
              ? t('advisory_published', { defaultValue: 'Published.' })
              : t('ui_advisory_studio_page_workflow_schema_synchronized_and_rea')}
          </span>
          <button type="button" onClick={onDismiss} aria-label={t('common_close', { defaultValue: 'Close' })} className="text-slate-400 hover:text-slate-900 dark:hover:text-white">
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>
      )}
      {errorMsg && (
        <div className="bg-slate-50 dark:bg-white/[0.04] border-b border-rose-500/30 px-6 py-2 text-xs text-rose-300 font-normal flex items-center gap-1.5">
          <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
          <span role="alert">{errorMsg}</span>
        </div>
      )}
  </>);
}
