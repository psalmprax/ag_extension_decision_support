import React, { useEffect, useState } from 'react';
import { CheckCircle2, RotateCcw, Trash2 } from 'lucide-react';
import toast from 'react-hot-toast';
import { useLanguage } from '@/lib/LanguageContext';
import { setThreadStatus, type ThreadStatus } from '@/api/chatbotService';
import type { Conversation } from '@/types/dashboard';

const ACTION = 'px-2.5 py-1.5 rounded-lg text-slate-600 dark:text-theme-text-secondary transition-colors border border-slate-900/[0.08] dark:border-white/[0.08] flex items-center gap-1.5 text-xs disabled:opacity-50';

/**
 * The officer's actions on the open farmer chat: mark it resolved (or open it again) and delete
 * it. The farmer writing again reopens a resolved chat on the server.
 */
export const ConversationActions: React.FC<{ conversation: Conversation; onDelete?: (id: string) => void }> = ({ conversation, onDelete }) => {
  const { t } = useLanguage();
  const [status, setStatus] = useState<ThreadStatus>(conversation.status === 'resolved' ? 'resolved' : 'active');
  const [saving, setSaving] = useState(false);
  useEffect(() => setStatus(conversation.status === 'resolved' ? 'resolved' : 'active'), [conversation.id, conversation.status]);

  const resolved = status === 'resolved';
  const toggle = async () => {
    setSaving(true);
    try {
      setStatus(await setThreadStatus(conversation.id, resolved ? 'active' : 'resolved'));
    } catch (error) {
      console.warn('Could not change the conversation status:', error);
      toast.error(t('chat_status_failed', { defaultValue: 'The chat could not be updated. Try again.' }));
    } finally {
      setSaving(false);
    }
  };

  const remove = () => {
    if (!onDelete) return;
    const name = conversation.farmerName || conversation.title;
    const question = name
      ? t('chat_delete_confirm_named', { name, defaultValue: 'Delete the conversation with {name}?' })
      : t('chat_delete_confirm', { defaultValue: 'Delete this conversation?' });
    if (window.confirm(question)) onDelete(conversation.id);
  };

  return (
    <div className="flex items-center gap-2 shrink-0">
      {resolved && <span className="text-xs text-emerald-800 dark:text-emerald-300">{t('chat_resolved', { defaultValue: 'Resolved' })}</span>}
      <button
        type="button"
        onClick={() => void toggle()}
        disabled={saving}
        aria-pressed={resolved}
        className={`${ACTION} hover:bg-emerald-500/10 hover:text-emerald-800 dark:hover:text-emerald-300`}
        title={resolved ? t('chat_reopen', { defaultValue: 'Reopen' }) : t('chat_mark_resolved', { defaultValue: 'Mark resolved' })}
      >
        {resolved ? <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" /> : <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />}
        <span className="hidden sm:inline">{resolved ? t('chat_reopen', { defaultValue: 'Reopen' }) : t('chat_mark_resolved', { defaultValue: 'Mark resolved' })}</span>
      </button>
      {onDelete && (
        <button
          type="button"
          onClick={remove}
          className={`${ACTION} hover:bg-rose-500/10 hover:text-rose-700 dark:hover:text-rose-300`}
          title={t('chat_delete_conversation', { defaultValue: 'Delete conversation' })}
        >
          <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
          <span className="hidden sm:inline">{t('common_delete')}</span>
        </button>
      )}
    </div>
  );
};
