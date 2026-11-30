import React from 'react';
import { Loader2, ShieldAlert, X } from 'lucide-react';
import { useLanguage } from '@/lib/LanguageContext';
import { AnalysisResultsHUD } from '@/pages/diagnostics/PhotoResult';
import type { FrameCheckState } from './useFrameCheck';

/** Said under the call before anyone checks a frame: what it costs and who should know. */
export const FrameCheckNote: React.FC = () => {
  const { t } = useLanguage();
  return (
    <p className="px-4 pb-3 text-xs text-gray-400">
      {t('frame_check_note', { defaultValue: 'Check this frame uses one photo check from your plan. Tell the farmer first: the still is kept with the result.' })}
    </p>
  );
};

/** The result of a frame check, below the call: the same result view as Disease diagnosis. */
export const FrameCheckPanel: React.FC<{ state: FrameCheckState; onClose: () => void }> = ({ state, onClose }) => {
  const { t } = useLanguage();
  if (state.status === 'idle') return null;

  const failure = state.status === 'failed'
    ? {
        upgrade: t('frame_check_upgrade', { defaultValue: 'Your plan does not include photo checks, which frame checks use. See Billing and access to get them.' }),
        limit: state.message || t('frame_check_limit', { defaultValue: 'You have used all the photo checks in your plan for this period.' }),
        unavailable: t('frame_check_unavailable', { defaultValue: 'The check is unavailable right now. Nothing was diagnosed, and no photo check was used.' }),
        error: t('frame_check_failed', { defaultValue: 'The frame could not be checked. Try again with the plant steady and in focus.' }),
      }[state.reason]
    : null;

  return (
    <section className="m-4 mt-0 rounded-lg bg-white dark:bg-theme-bg-secondary p-4 space-y-3" aria-label={t('frame_check_title', { defaultValue: 'Frame check' })}>
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-medium text-slate-900 dark:text-theme-text-primary">{t('frame_check_title', { defaultValue: 'Frame check' })}</h3>
        <button type="button" onClick={onClose} aria-label={t('frame_check_close', { defaultValue: 'Close the frame check' })} className="p-1 rounded-md text-slate-500 hover:text-slate-900 dark:hover:text-theme-text-primary">
          <X className="w-4 h-4" aria-hidden="true" />
        </button>
      </div>
      {state.status === 'checking' && (
        <div className="flex items-center gap-3" role="status">
          <img src={state.frame} alt={t('frame_check_still', { defaultValue: 'The still being checked' })} className="w-24 h-16 rounded-md object-cover" />
          <span className="flex items-center gap-2 text-sm text-slate-700 dark:text-theme-text-secondary">
            <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
            {t('frame_check_checking', { defaultValue: 'Checking…' })}
          </span>
        </div>
      )}
      {failure && (
        <p className="flex items-start gap-2 p-3 rounded-lg bg-amber-500/10 border border-amber-500/30 text-sm text-amber-900 dark:text-amber-300" role="alert">
          <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
          {failure}
        </p>
      )}
      {state.status === 'done' && (
        <AnalysisResultsHUD imageAnalysis={state.result} imagePreview={state.frame} offlineQueued={false} getSeverityColor={() => ''} />
      )}
    </section>
  );
};
