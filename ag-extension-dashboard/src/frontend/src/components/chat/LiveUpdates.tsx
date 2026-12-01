import React from 'react';
import { useLanguage } from '@/lib/LanguageContext';

/**
 * Whether new farmer messages arrive by themselves (socket) or only when a conversation is reopened.
 * className sets its display and text size.
 */
export const LiveUpdates: React.FC<{ connected: boolean; className?: string }> = ({ connected, className = 'inline-flex text-sm' }) => {
  const { t } = useLanguage();
  return (
    <span
      role="status"
      className={`${className} items-center gap-2 text-slate-500 dark:text-white/50`}
      title={connected ? undefined : t('chat_live_updates_off_hint', { defaultValue: 'New messages appear when you reopen a conversation.' })}
    >
      <span className={`w-2 h-2 rounded-full ${connected ? 'bg-emerald-600' : 'bg-amber-500'}`} aria-hidden="true" />
      {connected ? t('chat_live_updates_on', { defaultValue: 'Live updates on' }) : t('chat_live_updates_off', { defaultValue: 'Live updates off' })}
    </span>
  );
};
