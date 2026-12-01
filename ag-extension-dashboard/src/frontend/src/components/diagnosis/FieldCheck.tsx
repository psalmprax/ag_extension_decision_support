import React from 'react';
import { Info } from 'lucide-react';
import { labelInSentence, type DiseaseReference } from '@ag-extension/shared/api';
import { useLanguage } from '@/lib/LanguageContext';
import { useTranslatedTexts } from '@/hooks/useTranslatedTexts';
import { TranslationNotice } from './TranslationNotice';

const LIST = 'list-disc ps-5 space-y-1 text-sm text-slate-700 dark:text-theme-text-secondary';
const LIST_TITLE = 'text-xs font-medium text-slate-800 dark:text-theme-text-primary';

/**
 * For officers, under a possible cause that has an entry in the app's disease list: the signs the
 * photo check saw beside the entry's known signs, to confirm or rule it out on the farm, and the
 * entry's steps that use no product, as general practice to check against the area.
 */
export const FieldCheck: React.FC<{ seen: string[]; reference: DiseaseReference }> = ({ seen, reference }) => {
  const { t } = useLanguage();
  const { signs, nonChemicalSteps } = reference;
  const translation = useTranslatedTexts([...seen, ...signs, ...nonChemicalSteps]);
  const shownSeen = translation.texts.slice(0, seen.length);
  const shownSigns = translation.texts.slice(seen.length, seen.length + signs.length);
  const shownSteps = translation.texts.slice(seen.length + signs.length);
  const disease = labelInSentence(reference.name);

  return (
    <div className="pt-3 mt-1 border-t border-slate-900/[0.08] dark:border-white/[0.08] space-y-3">
      <h5 className="text-sm font-medium text-slate-900 dark:text-theme-text-primary">
        {t('diag_field_check_title', { defaultValue: 'Look for these in the field' })}
      </h5>
      <div className="grid gap-3 sm:grid-cols-2">
        {shownSeen.length > 0 && (
          <div className="space-y-1">
            <p className={LIST_TITLE}>{t('diag_field_check_seen', { defaultValue: 'Seen in the photo' })}</p>
            <ul className={LIST}>{shownSeen.map((sign, index) => <li key={index}>{sign}</li>)}</ul>
          </div>
        )}
        <div className="space-y-1">
          <p className={LIST_TITLE}>{t('diag_field_check_known', { defaultValue: 'Known signs of {disease}', disease })}</p>
          <ul className={LIST}>{shownSigns.map((sign, index) => <li key={index}>{sign}</li>)}</ul>
        </div>
      </div>
      {shownSteps.length > 0 && (
        <div className="space-y-1">
          <p className={LIST_TITLE}>{t('diag_field_check_steps', { defaultValue: 'Steps without products for {disease}', disease })}</p>
          <ul className={LIST}>{shownSteps.map((step, index) => <li key={index}>{step}</li>)}</ul>
          <p className="flex items-start gap-1.5 text-xs text-amber-800 dark:text-amber-300">
            <Info className="w-3.5 h-3.5 shrink-0 mt-0.5" aria-hidden="true" />
            {t('diag_field_check_general', { defaultValue: 'General practice: check it fits this area and crop before you advise it.' })}
          </p>
        </div>
      )}
      <TranslationNotice translation={translation} />
    </div>
  );
};
