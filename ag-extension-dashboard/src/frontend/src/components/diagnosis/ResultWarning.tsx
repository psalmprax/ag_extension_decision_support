import React from 'react';
import { ShieldAlert } from 'lucide-react';
import { useLanguage } from '@/lib/LanguageContext';
import type { DiagnosisValidation } from '@/components/diagnosisTests/DiagnosisValidationNote';

export type ResultAudience = 'farmer' | 'officer';

/**
 * The one warning on a photo result: how the check did on labelled photos of this crop and
 * problem, then who confirms before any treatment, said to the person reading it. It
 * replaces the separate validation line, "not a confirmed diagnosis" box and per-cause notice.
 */
export const ResultWarning: React.FC<{ validation?: DiagnosisValidation | null; audience: ResultAudience }> = ({ validation, audience }) => {
  const { t } = useLanguage();
  const right = validation?.accuracy === null || validation?.accuracy === undefined ? 0 : Math.round(validation.accuracy * 100);
  const evidence = !validation
    ? null
    : validation.status === 'tested'
      ? t('diag_note_tested', { samples: validation.samples, right, defaultValue: 'Tested on {samples} labelled photos of this crop and problem: right {right}% of the time.' })
      : validation.status === 'below_threshold'
        ? t('diag_evidence_below', { samples: validation.samples, right, defaultValue: 'On {samples} labelled photos of this crop and problem it was right only {right}% of the time.' })
        : t('diag_evidence_untested', { defaultValue: 'Not yet tested on labelled photos of this crop and problem.' });
  const action = audience === 'farmer'
    ? t('diag_warn_farmer', { defaultValue: 'This is what the photo suggests, not a confirmed diagnosis. Ask your extension officer to confirm it before you treat, and use only products approved in your country, as the label says.' })
    : t('diag_warn_officer', { defaultValue: 'Not a confirmed diagnosis. Confirm it on the farm before advising treatment, and advise only products approved in the country, used as the label says.' });

  return (
    <div className="p-3.5 rounded-lg bg-amber-500/10 border border-amber-500/30 flex items-start gap-2 text-sm text-amber-900 dark:text-amber-300" role="note">
      <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
      <p>{evidence ? `${evidence} ${action}` : action}</p>
    </div>
  );
};
