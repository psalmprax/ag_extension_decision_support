import React from 'react';
import { Check } from 'lucide-react';
import { DIAGNOSIS_STEPS, type DiagnosisStepKey } from '@ag-extension/shared/api';
import { useLanguage } from '@/lib/LanguageContext';

/**
 * What to do after a photo check. The standard steps come by key and are shown in the
 * reader's language from the app's own wording; older results without keys show the
 * server's text as it was translated for them.
 */
export const ResultSteps: React.FC<{ title: string; stepKeys?: DiagnosisStepKey[]; fallback: string[] }> = ({ title, stepKeys, fallback }) => {
  const { t } = useLanguage();
  const steps = stepKeys && stepKeys.length > 0
    ? stepKeys.map(key => t(`diag_step_${key}`, { defaultValue: DIAGNOSIS_STEPS[key] }))
    : fallback;
  if (steps.length === 0) return null;
  return (
    <div className="space-y-2">
      <h4 className="text-sm font-medium text-slate-900 dark:text-theme-text-primary">{title}</h4>
      <ul className="space-y-1.5">
        {steps.map(step => (
          <li key={step} className="p-2.5 rounded-lg bg-white dark:bg-theme-bg-primary border border-slate-900/[0.08] dark:border-white/[0.08] text-sm text-slate-700 dark:text-theme-text-secondary flex items-start gap-2">
            <Check className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" aria-hidden="true" />
            <span>{step}</span>
          </li>
        ))}
      </ul>
    </div>
  );
};
