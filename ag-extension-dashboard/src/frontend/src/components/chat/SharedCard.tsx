import React from 'react';
import { BookOpen, Leaf } from 'lucide-react';
import {
  DIAGNOSIS_STEPS,
  labelInSentence,
  type SharedAnswerCard,
  type SharedCard as SharedCardData,
  type SharedDiagnosisCard,
} from '@ag-extension/shared/api';
import { useLanguage } from '@/lib/LanguageContext';
import { useHowSure } from '@/hooks/useHowSure';
import { useTranslatedTexts } from '@/hooks/useTranslatedTexts';
import { formatDayMonth } from '@/lib/appLocale';
import { farmerSteps } from '@/components/diagnosis/farmerSteps';
import { TranslationNotice } from '@/components/diagnosis/TranslationNotice';
import { ChatMarkdown } from './ChatMarkdown';
import { SourceList, UnverifiedNote } from './AnswerSources';

type Viewer = 'officer' | 'farmer';

const CARD = 'mt-1 p-3 rounded-lg space-y-2 bg-white text-slate-800 border border-slate-900/[0.08] dark:bg-theme-bg-primary dark:text-theme-text-secondary dark:border-white/[0.08]';
const CARD_TITLE = 'flex items-center gap-1.5 text-xs font-medium text-slate-900 dark:text-theme-text-primary';

/** A shared photo check: the likeliest cause, how sure, and the steps in the reader's version. */
const DiagnosisCard: React.FC<{ card: SharedDiagnosisCard; viewer: Viewer }> = ({ card, viewer }) => {
  const { t } = useLanguage();
  const howSure = useHowSure();
  const translation = useTranslatedTexts([card.cause ?? '', card.crop ?? '']);
  const [cause, crop] = translation.texts;
  const stepKeys = viewer === 'farmer' ? farmerSteps(card.stepKeys) ?? [] : card.stepKeys;
  return (
    <div className={CARD} data-shared="diagnosis">
      <p className={CARD_TITLE}>
        <Leaf className="w-3.5 h-3.5 shrink-0 text-emerald-700 dark:text-emerald-400" aria-hidden="true" />
        {crop
          ? t('share_card_photo_check_crop', { defaultValue: 'Photo check of {crop}, {date}', crop, date: formatDayMonth(card.checkedAt) })
          : t('share_card_photo_check', { defaultValue: 'Photo check, {date}', date: formatDayMonth(card.checkedAt) })}
      </p>
      {card.cause ? (
        <p className="text-sm">
          <span className="font-medium text-slate-900 dark:text-theme-text-primary">
            {t('share_card_possible', { defaultValue: 'Possibly {disease}', disease: labelInSentence(cause || card.cause) })}
          </span>
          {card.confidence !== null && <span className="block text-xs">{howSure(card.confidence)}</span>}
        </p>
      ) : (
        <p className="text-sm">{t('share_card_no_cause', { defaultValue: 'The check found no clear cause.' })}</p>
      )}
      {stepKeys.length > 0 && (
        <ul className="list-disc ps-5 space-y-1 text-xs">
          {stepKeys.map(key => <li key={key}>{t(`diag_step_${key}`, { defaultValue: DIAGNOSIS_STEPS[key] })}</li>)}
        </ul>
      )}
      <p className="text-xxs text-slate-600 dark:text-theme-text-muted">
        {t('share_card_not_confirmed', { defaultValue: 'From a photo only, not confirmed by an expert.' })}
      </p>
      <TranslationNotice translation={translation} />
    </div>
  );
};

/** A shared Knowledge or AI agronomist answer: the question, the answer and what it rests on. */
const AnswerCard: React.FC<{ card: SharedAnswerCard; viewer: Viewer }> = ({ card, viewer }) => {
  const { t } = useLanguage();
  const translation = useTranslatedTexts([card.question, card.answer], card.language || 'en');
  const [question, answer] = translation.texts;
  return (
    <div className={CARD} data-shared="answer">
      <p className={CARD_TITLE}>
        <BookOpen className="w-3.5 h-3.5 shrink-0 text-emerald-700 dark:text-emerald-400" aria-hidden="true" />
        {card.from === 'knowledge'
          ? t('share_card_from_knowledge', { defaultValue: 'From the Knowledge base' })
          : t('share_card_from_ai', { defaultValue: 'From the AI agronomist' })}
      </p>
      <p className="text-sm font-medium text-slate-900 dark:text-theme-text-primary">{question}</p>
      <div className="text-xs"><ChatMarkdown content={answer} /></div>
      {card.basis === 'sources' ? <SourceList sources={card.sources} /> : <UnverifiedNote viewer={viewer} />}
      <TranslationNotice translation={translation} />
    </div>
  );
};

/** The card a shared item carries in the chat, as the server built it. Unknown kinds show nothing. */
export const SharedCard: React.FC<{ card: SharedCardData; viewer: Viewer }> = ({ card, viewer }) => {
  if (card.kind === 'diagnosis') return <DiagnosisCard card={card} viewer={viewer} />;
  if (card.kind === 'answer') return <AnswerCard card={card} viewer={viewer} />;
  return null;
};
