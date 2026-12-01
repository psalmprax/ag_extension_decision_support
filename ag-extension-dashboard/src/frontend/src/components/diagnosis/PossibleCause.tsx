import React from 'react';
import { ShieldAlert } from 'lucide-react';
import { cleanDiagnosisLabel, labelInSentence } from '@ag-extension/shared/api';
import { useLanguage } from '@/lib/LanguageContext';
import { useHowSure } from '@/hooks/useHowSure';
import { useTranslatedTexts } from '@/hooks/useTranslatedTexts';
import { TranslationNotice } from './TranslationNotice';

export interface PossibleCauseProps {
  disease: string;
  /** 0–1, as the check reported it. */
  confidence: number;
  /**
   * How serious the problem looks, where the check judged that (photo checks). Symptom
   * checks report how well the signs matched in this field, so they leave it out.
   */
  severity?: string;
  description: string;
  /** Signs of this disease the check reported, if any. */
  symptoms?: string[];
  /** A reminder to confirm before treating; left out where the page shows one warning for all causes. */
  safetyNotice?: string;
  /** True only when a checked source backs this and no expert review is pending. */
  confirmedBySource: boolean;
  /**
   * How this check did on labelled photos of the crop and problem, when it passed that test:
   * shown instead of the model's own guess, which is not a measured accuracy.
   */
  measured?: { samples: number; right: number };
  onMore?: () => void;
  /** More about this cause, inside its card (an officer's field check). */
  children?: React.ReactNode;
}

const SERIOUSNESS: Record<string, { key: string; english: string; tone: string }> = {
  mild: { key: 'diag_serious_mild', english: 'mild', tone: 'text-emerald-800 dark:text-emerald-300 bg-emerald-500/10' },
  moderate: { key: 'diag_serious_moderate', english: 'moderate', tone: 'text-amber-800 dark:text-amber-300 bg-amber-500/10' },
  severe: { key: 'diag_serious_severe', english: 'severe', tone: 'text-rose-800 dark:text-rose-300 bg-rose-500/10' },
};

/**
 * One thing a symptom or photo check thinks the problem could be, said the way an
 * officer would: "Possible late blight", how sure, how serious, what it is, and (where the
 * page has no warning of its own) the reminder to confirm before treating.
 */
export const PossibleCause: React.FC<PossibleCauseProps> = ({
  disease,
  confidence,
  severity,
  description,
  symptoms,
  safetyNotice,
  confirmedBySource,
  measured,
  onMore,
  children,
}) => {
  const { t } = useLanguage();
  const howSure = useHowSure();
  const seriousness = severity ? SERIOUSNESS[severity.toLowerCase()] : undefined;
  // What the check wrote is in English; it is shown in the app language, with the original a tap away.
  // Older results carry the model's own hedging ("Unconfirmed ...") and Title Case.
  const label = cleanDiagnosisLabel(disease);
  const translation = useTranslatedTexts([label, description, safetyNotice ?? '', ...(symptoms ?? [])]);
  const [shownDisease, shownDescription, shownNotice, ...shownSymptoms] = translation.texts;
  // The English name stays beside a translated one: it is the name in sources and on product labels.
  // Untranslated, it reads inside the sentence: "Possible cassava mosaic disease (CMD)".
  const diseaseName = shownDisease === label ? labelInSentence(label) : `${shownDisease} (${label})`;
  const name = confirmedBySource
    ? t('diag_looks_like', { defaultValue: 'Looks like {disease}', disease: diseaseName })
    : t('diag_possible', { defaultValue: 'Possible {disease}', disease: diseaseName });

  return (
    <div className="p-4 rounded-lg bg-white dark:bg-theme-bg-primary border border-slate-900/[0.08] dark:border-white/[0.08] space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="text-sm font-medium text-slate-900 dark:text-theme-text-primary">{name}</h4>
        {seriousness && (
          <span className={`px-2 py-0.5 rounded text-xs ${seriousness.tone}`}>
            {t('diag_how_serious', { defaultValue: 'How serious: {level}', level: t(seriousness.key, seriousness.english) })}
          </span>
        )}
      </div>
      <p className="flex flex-wrap justify-between gap-2 text-xs text-slate-700 dark:text-theme-text-secondary">
        <span>
          {measured
            ? t('diag_measured', { defaultValue: 'Right {right}% of the time on {samples} labelled photos of this crop', right: measured.right, samples: measured.samples })
            : howSure(confidence)}
        </span>
        <span className="text-slate-600 dark:text-theme-text-muted">
          {confirmedBySource
            ? t('diag_source_checked', 'From a checked source')
            : t('diag_source_unchecked', 'From this check')}
        </span>
      </p>
      <p className="text-sm text-slate-800 dark:text-theme-text-secondary leading-relaxed">{shownDescription}</p>
      {shownSymptoms.length > 0 && (
        <p className="text-xs text-slate-700 dark:text-theme-text-secondary">
          {t('diag_signs', { defaultValue: 'Signs: {signs}', signs: shownSymptoms.join('; ') })}
        </p>
      )}
      {safetyNotice && (
        <p className="flex items-start gap-1.5 text-xs text-amber-800 dark:text-amber-300">
          <ShieldAlert className="w-3.5 h-3.5 shrink-0 mt-0.5" aria-hidden="true" />
          {shownNotice}
        </p>
      )}
      <TranslationNotice translation={translation} />
      {children}
      {onMore && (
        <div className="pt-2 border-t border-slate-900/[0.08] dark:border-white/[0.08] flex justify-end">
          <button
            type="button"
            onClick={onMore}
            className="text-xs font-medium text-emerald-700 hover:text-emerald-900 dark:text-emerald-400 dark:hover:text-emerald-300"
          >
            {t('diag_more_about', { defaultValue: 'More about {disease}', disease })}
          </button>
        </div>
      )}
    </div>
  );
};
