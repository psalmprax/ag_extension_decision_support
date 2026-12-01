import React from 'react';
import type { Citation } from '@/api/knowledgeService';
import { useLanguage } from '@/lib/LanguageContext';
import { ShareActions } from '@/components/share/ShareActions';
import { isShareableGuideId } from './guideIds';


/** The guides an answer used, each with how well it matched and a way to share it. */
export const CitationList: React.FC<{ citations: Citation[] }> = ({ citations }) => {
  const { t } = useLanguage();
  return (
    <div className="space-y-3">
      <span className="text-xxs font-medium text-slate-500 dark:text-theme-text-muted">
        {t('kb_citations_heading', { defaultValue: 'Guides this answer used ({count})', count: citations.length })}
      </span>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {citations.map((cite, i) => (
          <div
            key={`${cite.sourceId}-${i}`}
            className="p-4 rounded-xl bg-slate-50 dark:bg-theme-bg-primary/60 border border-slate-200 hover:border-amber-500/40 dark:border-amber-500/20 dark:hover:border-amber-500/40 transition-all space-y-2"
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-slate-900 dark:text-white truncate max-w-[200px]">{cite.title}</span>
              <span className="text-xxs px-2 py-0.5 rounded-md bg-amber-500/10 text-amber-800 dark:text-amber-300 font-medium">{cite.category}</span>
            </div>
            <p className="text-xs text-slate-700 dark:text-theme-text-secondary leading-relaxed line-clamp-3">{cite.excerpt}</p>
            <div className="pt-2 border-t border-slate-200 dark:border-white/5 flex items-center justify-between gap-2 text-xxs text-slate-500 dark:text-theme-text-muted">
              <span className="text-amber-800 dark:text-amber-300 font-medium">
                {t('kb_match', { defaultValue: '{percent}% match to your question', percent: Math.round(cite.score * 100) })}
              </span>
              {isShareableGuideId(cite.sourceId) && (
                <ShareActions
                  compact
                  prepare={() => ({
                    ref: { kind: 'guide', id: cite.sourceId },
                    title: cite.title,
                    text: t('share_guide_message', { defaultValue: 'Here is a guide that may help: {title}', title: cite.title }),
                    photo: null,
                  })}
                  smsText={`${cite.title}: ${cite.excerpt}`}
                />
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};
