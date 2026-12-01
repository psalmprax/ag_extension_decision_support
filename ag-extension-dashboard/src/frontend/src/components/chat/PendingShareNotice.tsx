import React from 'react';
import { Share2, X } from 'lucide-react';
import { useLanguage } from '@/lib/LanguageContext';
import { useChatShare } from '@/store/chatShare';

/** On Farmer chat with no chat open: what is waiting to be shared, and where to send it. */
export const PendingShareNotice: React.FC = () => {
  const { t } = useLanguage();
  const { pending, setPending } = useChatShare();
  if (!pending) return null;
  return (
    <div role="status" className="m-3 p-3 rounded-lg border border-emerald-500/30 bg-emerald-500/5 flex items-start gap-3">
      <Share2 className="w-4 h-4 mt-0.5 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
      <div className="min-w-0 flex-1 text-sm">
        <p className="font-medium text-slate-900 dark:text-theme-text-primary truncate">{pending.title}</p>
        <p className="text-xs text-slate-600 dark:text-theme-text-secondary">
          {t('chat_share_pick_chat', { defaultValue: 'Open a farmer’s chat, or start one, to send this.' })}
        </p>
      </div>
      <button
        type="button"
        onClick={() => setPending(null)}
        aria-label={t('chat_share_discard', { defaultValue: 'Do not send this' })}
        className="h-8 w-8 shrink-0 flex items-center justify-center rounded-md text-slate-600 dark:text-theme-text-secondary hover:bg-slate-900/[0.06] dark:hover:bg-white/[0.08]"
      >
        <X className="w-4 h-4" aria-hidden="true" />
      </button>
    </div>
  );
};
