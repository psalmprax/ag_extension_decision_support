import React from 'react';
import { ClipboardCheck } from 'lucide-react';
import { useLanguage } from '@/lib/LanguageContext';
import type { DiagnosisValidation } from '@/components/diagnosisTests/DiagnosisValidationNote';

export type ResultAudience = 'farmer' | 'officer';

/**
 * The one note on a photo result: how the check did on labelled photos of this crop and problem
 * (when it has been tested), then the next step before any treatment, said to the person reading
 * it. Worded as a next step, not a warning: the result is a good start, and someone who knows
 * the farm confirms it before treating.
 */
export const ResultWarning: React.FC<{ validation?: DiagnosisValidation | null; audience: ResultAudience }> = ({ validation, audience }) => {
  const { t } = useLanguage();
  const right = validation?.accuracy === null || validation?.accuracy === undefined ? 0 : Math.round(validation.accuracy * 100);
  const evidence = !validation
    ? null
    : validation.status === 'tested'
      ? t('diag_note_tested', { samples: validation.samples, right, defaultValue: 'Tested on {samples} labelled photos of this crop and problem: right {right}% of the time.' })
      : validation.status === 'below_threshold'
        ? t('diag_evidence_below', { samples: validation.samples, right, defaultValue: 'On {samples} labelled photos of this crop and problem it was right {right}% of the time.' })
        : null;
  const action = audience === 'farmer'
    ? t('diag_warn_farmer', { defaultValue: 'Next step: show this to your extension officer before you treat, and use only products approved in your country, as the label says.' })
    : t('diag_warn_officer', { defaultValue: 'Next step: check the plant on the farm before advising treatment, and advise only products approved in the country, used as the label says.' });

  return (
    <div className="p-3.5 rounded-lg bg-emerald-500/10 border border-emerald-500/30 flex items-start gap-2 text-sm text-slate-800 dark:text-theme-text-primary" role="note">
      <ClipboardCheck className="w-4 h-4 shrink-0 mt-0.5 text-emerald-700 dark:text-emerald-400" aria-hidden="true" />
      <p>{evidence ? `${evidence} ${action}` : action}</p>
    </div>
  );
};
