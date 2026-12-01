import React, { useEffect, useRef } from 'react';
import { History, Loader2, X } from 'lucide-react';
import type { SavedDiagnosisResult } from '@/api/diseaseService';
import { useLanguage } from '@/lib/LanguageContext';
import { AnalysisResultsHUD, type ImageAnalysisData } from './PhotoResult';
import { formatWhen } from './formatWhen';

export interface SavedResultState {
  isLoading: boolean;
  isError: boolean;
  data: SavedDiagnosisResult<ImageAnalysisData> | undefined;
  retry: () => void;
}

/**
 * A past photo check opened from the history: when it was made, then the result as it was shown
 * then. The photo itself is not kept, so the result has no picture.
 */
export const SavedPhotoResult: React.FC<{
  createdAt: string;
  result: SavedResultState;
  onClose: () => void;
  getSeverityColor: (severity: string) => string;
}> = ({ createdAt, result, onClose, getSeverityColor }) => {
  const { t } = useLanguage();
  const root = useRef<HTMLDivElement>(null);

  // Brings the result into view: below the history on a phone, at the top of its column on a wide screen.
  useEffect(() => {
    root.current?.scrollIntoView?.({ block: 'start', behavior: 'smooth' });
  }, [createdAt]);

  return (
    <div ref={root} className="space-y-3">
      <div className="flex items-center justify-between gap-3 p-3 rounded-lg bg-emerald-500/10 border border-emerald-500/30">
        <p className="flex items-center gap-2 text-sm text-slate-800 dark:text-theme-text-primary">
          <History className="w-4 h-4 shrink-0 text-emerald-700 dark:text-emerald-400" aria-hidden="true" />
          {t('diag_saved_result_from', { defaultValue: 'Saved result from {when}', when: formatWhen(createdAt) })}
        </p>
        <button
          type="button"
          onClick={onClose}
          aria-label={t('diag_saved_result_close', { defaultValue: 'Close saved result' })}
          className="h-8 w-8 shrink-0 flex items-center justify-center rounded-md text-slate-600 dark:text-theme-text-secondary hover:bg-slate-900/[0.06] dark:hover:bg-white/[0.08] focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500"
        >
          <X className="w-4 h-4" aria-hidden="true" />
        </button>
      </div>

      {result.isLoading ? (
        <div className="py-12 flex justify-center" role="status">
          <Loader2 className="w-5 h-5 animate-spin text-slate-500" aria-label={t('loading', { defaultValue: 'Loading' })} />
        </div>
      ) : result.isError || !result.data ? (
        <div className="py-8 text-center space-y-2">
          <p className="text-sm text-slate-700 dark:text-theme-text-secondary">
            {t('diag_saved_result_failed', { defaultValue: 'The saved result could not be loaded.' })}
          </p>
          <button type="button" onClick={result.retry} className="text-sm font-medium text-emerald-700 dark:text-emerald-400 hover:underline">
            {t('ui_diagnosis_history_panel_try_again', { defaultValue: 'Try again' })}
          </button>
        </div>
      ) : (
        <AnalysisResultsHUD
          imageAnalysis={result.data.analysis}
          imagePreview={null}
          offlineQueued={false}
          getSeverityColor={getSeverityColor}
          cropType={result.data.cropType ?? undefined}
          shareId={result.data.id}
        />
      )}
    </div>
  );
};
