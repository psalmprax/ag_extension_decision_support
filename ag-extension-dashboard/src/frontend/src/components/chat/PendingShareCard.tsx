import React, { useEffect, useMemo, useState } from 'react';
import { Leaf, Loader2, Send, Share2, X } from 'lucide-react';
import toast from 'react-hot-toast';
import { useLanguage } from '@/lib/LanguageContext';
import { getApiErrorMessage } from '@/lib/apiError';
import { useChatShare } from '@/store/chatShare';
import { sendThreadMessage } from '@/api/chatbotService';
import { useSendThreadPhotos } from '@/hooks/useSendThreadPhotos';
import { PRIMARY_BUTTON, SECONDARY_BUTTON } from '@/components/ui/controlStyles';
import type { PhotoTarget } from './ChatPhotoButton';

interface PendingShareCardProps {
  resolveTarget: () => Promise<PhotoTarget>;
  /** The composer text: the share's summary is put there for the sender to read and change. */
  caption: string;
  setCaption: (value: string) => void;
  language?: string;
  onSent: (conversationId: string) => void | Promise<void>;
  /** The Send button: "Send to my officer" for a farmer, "Send to the farmer" for an officer. */
  sendLabel: string;
}

/**
 * A photo check or answer someone chose to share, waiting above the message box: what it is,
 * the photo if there is one, the summary (in the message box, to edit), and Send. Nothing goes
 * until they send it; the server then adds the card.
 */
export const PendingShareCard: React.FC<PendingShareCardProps> = ({ resolveTarget, caption, setCaption, language, onSent, sendLabel }) => {
  const { t } = useLanguage();
  const { pending, clearPending } = useChatShare();
  const { sendPhotos, sending: sendingPhoto } = useSendThreadPhotos(resolveTarget, language, onSent);
  const [sendingText, setSendingText] = useState(false);
  const preview = useMemo(() => (pending?.photo ? URL.createObjectURL(pending.photo) : null), [pending?.photo]);

  useEffect(() => () => {
    if (preview) URL.revokeObjectURL(preview);
  }, [preview]);
  // The summary goes into the message box once, when the share arrives.
  useEffect(() => {
    if (pending?.text) setCaption(pending.text);
  }, [pending?.text, setCaption]);

  if (!pending || (!pending.photo && !pending.ref)) return null;
  const sending = sendingPhoto || sendingText;

  const done = (share: NonNullable<typeof pending>) => {
    if (useChatShare.getState().pending !== share) return;
    setCaption('');
    clearPending(share);
  };
  const sendWithoutPhoto = async () => {
    const share = pending;
    if (!share) return;
    setSendingText(true);
    try {
      const target = await resolveTarget();
      await sendThreadMessage(target.conversationId, caption.trim(), language, undefined, undefined, undefined, share.ref);
      await onSent(target.conversationId);
      done(share);
    } catch (error) {
      console.error('Sharing into the chat failed:', error);
      toast.error(getApiErrorMessage(error, t('chat_share_failed', { defaultValue: 'It could not be shared. Try again.' })));
    } finally {
      setSendingText(false);
    }
  };
  const send = async () => {
    const share = pending;
    if (!share) return;
    if (!share.photo) return sendWithoutPhoto();
    if (await sendPhotos([share.photo], caption, share.ref)) done(share);
  };

  const Icon = pending.photo ? Leaf : Share2;
  return (
    <div className="mx-3 mt-3 p-3 rounded-lg border border-emerald-500/30 bg-emerald-500/5 flex items-center gap-3">
      {preview && <img src={preview} alt={t('chat_check_photo_alt', { defaultValue: 'The photo you checked' })} className="w-14 h-14 rounded-md object-cover shrink-0" />}
      <div className="min-w-0 flex-1">
        <p className="flex items-center gap-1.5 text-sm font-medium text-slate-900 dark:text-theme-text-primary">
          <Icon className="w-4 h-4 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
          <span className="truncate">{pending.title}</span>
        </p>
        <p className="text-xs text-slate-600 dark:text-theme-text-secondary">
          {t('chat_share_hint', { defaultValue: 'This goes with the message below. Change the message if you like, then send.' })}
        </p>
      </div>
      <button type="button" className={PRIMARY_BUTTON} onClick={() => void send()} disabled={sending}>
        {sending ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <Send className="w-4 h-4" aria-hidden="true" />}
        {sendLabel}
      </button>
      <button
        type="button"
        className={SECONDARY_BUTTON}
        onClick={() => done(pending)}
        disabled={sending}
        aria-label={t('chat_share_discard', { defaultValue: 'Do not send this' })}
      >
        <X className="w-4 h-4" aria-hidden="true" />
      </button>
    </div>
  );
};
