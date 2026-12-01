import React from 'react';
import { BookOpen } from 'lucide-react';
import type { SharedGuideCard } from '@ag-extension/shared/api';
import { useLanguage } from '@/lib/LanguageContext';
import { useTranslatedTexts } from '@/hooks/useTranslatedTexts';
import { TranslationNotice } from '@/components/diagnosis/TranslationNotice';
import { CARD, CARD_TITLE } from './SharedFarmCards';

const NOTE = 'text-xxs text-slate-600 dark:text-theme-text-muted';

/** A Knowledge guide shared into the chat: what it covers, where it was written for, and who published it. */
export const GuideShareCard: React.FC<{ card: SharedGuideCard }> = ({ card }) => {
  const { t } = useLanguage();
  const translation = useTranslatedTexts([card.title, card.summary]);
  const [title, summary] = translation.texts;
  const coverage = [...card.crops, ...card.regions].join(', ');
  return (
    <div className={CARD} data-shared="guide">
      <p className={CARD_TITLE}>
        <BookOpen className="w-3.5 h-3.5 shrink-0 text-emerald-700 dark:text-emerald-400" aria-hidden="true" />
        {t('share_card_guide', { defaultValue: 'Guide' })}
      </p>
      <p className="text-sm font-medium text-slate-900 dark:text-theme-text-primary">{title}</p>
      {summary && <p className="text-sm">{summary}</p>}
      {coverage && <p className={NOTE}>{t('share_card_guide_for', { defaultValue: 'For {what}', what: coverage })}</p>}
      {card.source && (
        <p className="text-xs">
          {card.sourceUrl ? (
            <a href={card.sourceUrl} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2 text-emerald-800 dark:text-emerald-300">
              {t('share_card_guide_from', { defaultValue: 'From {source}', source: card.source })}
            </a>
          ) : t('share_card_guide_from', { defaultValue: 'From {source}', source: card.source })}
        </p>
      )}
      <TranslationNotice translation={translation} />
    </div>
  );
};
