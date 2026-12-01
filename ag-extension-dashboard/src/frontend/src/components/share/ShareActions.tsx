import React from 'react';
import { MessageSquare, Smartphone } from 'lucide-react';
import toast from 'react-hot-toast';
import { useLanguage } from '@/lib/LanguageContext';
import { useAppStore } from '@/store/useAppStore';
import { useChatShare, type PendingShare } from '@/store/chatShare';
import { openSmsComposer, type SmsRecipient } from '@/lib/smsComposer';
import { SECONDARY_BUTTON } from '@/components/ui/controlStyles';

const COMPACT_BUTTON = 'h-9 w-9 inline-flex items-center justify-center rounded-md text-slate-600 dark:text-theme-text-secondary hover:bg-slate-900/[0.05] dark:hover:bg-white/[0.06] disabled:opacity-50';

interface ShareActionsProps {
  /** What to share into a chat; built when the button is pressed (a photo may need reading). */
  prepare: () => PendingShare | Promise<PendingShare>;
  /** The plain text an SMS starts from; the SMS page shortens and lets the officer edit it. */
  smsText: string;
  disabled?: boolean;
  /** The farmer an SMS is for, when the item is about one farmer. */
  smsTo?: SmsRecipient;
  /** Icon buttons with their names as labels, for tight rows such as a visit card. */
  compact?: boolean;
}

/**
 * Share buttons for a result or an answer. A farmer sends it to their officer; staff send it
 * to a farmer's chat, or open the SMS page with it. Nothing is sent from here.
 */
export const ShareActions: React.FC<ShareActionsProps> = ({ prepare, smsText, disabled, smsTo, compact }) => {
  const { t } = useLanguage();
  const isFarmer = useAppStore(s => s.user?.role) === 'farmer';
  const setActiveTab = useAppStore(s => s.setActiveTab);
  const setPending = useChatShare(s => s.setPending);

  const toChat = async () => {
    const pending = await prepare();
    setPending(pending);
    setActiveTab(isFarmer ? 'officerchat' : 'farmerchat');
    if (!isFarmer && !pending.farmer) toast(t('chat_share_pick_chat', { defaultValue: 'Open a farmer’s chat, or start one, to send this.' }));
  };
  const toSms = () => {
    const shortened = openSmsComposer(smsText, smsTo);
    if (shortened) toast(t('share_sms_shortened', { defaultValue: 'Shortened to fit an SMS. Check it before you send.' }));
  };
  const chatLabel = isFarmer ? t('share_with_my_officer', { defaultValue: 'Share with my officer' }) : t('share_to_chat', { defaultValue: 'Share to chat' });
  const smsLabel = t('share_as_sms', { defaultValue: 'Send as SMS' });
  const look = compact ? COMPACT_BUTTON : SECONDARY_BUTTON;

  return (
    <div className={compact ? 'flex gap-1' : 'flex flex-wrap gap-2'}>
      <button type="button" className={look} onClick={() => void toChat()} disabled={disabled} aria-label={compact ? chatLabel : undefined} title={compact ? chatLabel : undefined}>
        <MessageSquare className="w-4 h-4" aria-hidden="true" />
        {!compact && chatLabel}
      </button>
      {!isFarmer && (
        <button type="button" className={look} onClick={toSms} disabled={disabled || !smsText.trim()} aria-label={compact ? smsLabel : undefined} title={compact ? smsLabel : undefined}>
          <Smartphone className="w-4 h-4" aria-hidden="true" />
          {!compact && smsLabel}
        </button>
      )}
    </div>
  );
};
