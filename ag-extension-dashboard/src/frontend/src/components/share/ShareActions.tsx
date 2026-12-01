import React from 'react';
import { MessageSquare, Smartphone } from 'lucide-react';
import toast from 'react-hot-toast';
import { useLanguage } from '@/lib/LanguageContext';
import { useAppStore } from '@/store/useAppStore';
import { useChatShare, type PendingShare } from '@/store/chatShare';
import { openSmsComposer } from '@/lib/smsComposer';
import { SECONDARY_BUTTON } from '@/components/ui/controlStyles';

interface ShareActionsProps {
  /** What to share into a chat; built when the button is pressed (a photo may need reading). */
  prepare: () => PendingShare | Promise<PendingShare>;
  /** The plain text an SMS starts from; the SMS page shortens and lets the officer edit it. */
  smsText: string;
  disabled?: boolean;
}

/**
 * Share buttons for a result or an answer. A farmer sends it to their officer; staff send it
 * to a farmer's chat, or open the SMS page with it. Nothing is sent from here.
 */
export const ShareActions: React.FC<ShareActionsProps> = ({ prepare, smsText, disabled }) => {
  const { t } = useLanguage();
  const isFarmer = useAppStore(s => s.user?.role) === 'farmer';
  const setActiveTab = useAppStore(s => s.setActiveTab);
  const setPending = useChatShare(s => s.setPending);

  const toChat = async () => {
    setPending(await prepare());
    setActiveTab(isFarmer ? 'officerchat' : 'farmerchat');
    if (!isFarmer) toast(t('chat_share_pick_chat', { defaultValue: 'Open a farmer’s chat, or start one, to send this.' }));
  };
  const toSms = () => {
    const shortened = openSmsComposer(smsText);
    if (shortened) toast(t('share_sms_shortened', { defaultValue: 'Shortened to fit an SMS. Check it before you send.' }));
  };

  return (
    <div className="flex flex-wrap gap-2">
      <button type="button" className={SECONDARY_BUTTON} onClick={() => void toChat()} disabled={disabled}>
        <MessageSquare className="w-4 h-4" aria-hidden="true" />
        {isFarmer ? t('share_with_my_officer', { defaultValue: 'Share with my officer' }) : t('share_to_chat', { defaultValue: 'Share to chat' })}
      </button>
      {!isFarmer && (
        <button type="button" className={SECONDARY_BUTTON} onClick={toSms} disabled={disabled || !smsText.trim()}>
          <Smartphone className="w-4 h-4" aria-hidden="true" />
          {t('share_as_sms', { defaultValue: 'Send as SMS' })}
        </button>
      )}
    </div>
  );
};
