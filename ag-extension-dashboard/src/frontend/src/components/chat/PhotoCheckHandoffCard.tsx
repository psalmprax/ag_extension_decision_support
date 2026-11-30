import React, { useEffect, useMemo } from 'react';
import { Leaf, Loader2, Send, X } from 'lucide-react';
import { useLanguage } from '@/lib/LanguageContext';
import { usePhotoCheckHandoff } from '@/store/photoCheckHandoff';
import { useSendThreadPhotos } from '@/hooks/useSendThreadPhotos';
import { PRIMARY_BUTTON, SECONDARY_BUTTON } from '@/components/ui/controlStyles';
import type { PhotoTarget } from './ChatPhotoButton';

interface PhotoCheckHandoffCardProps {
  resolveTarget: () => Promise<PhotoTarget>;
  /** The composer text: the check's summary is put there for the farmer to read and change. */
  caption: string;
  setCaption: (value: string) => void;
  language?: string;
  onSent: (conversationId: string) => void | Promise<void>;
}

/**
 * A photo check the farmer chose to show their officer, waiting above the composer: the photo,
 * the summary (in the composer, to edit), and Send. Nothing goes until the farmer sends it.
 */
export const PhotoCheckHandoffCard: React.FC<PhotoCheckHandoffCardProps> = ({ resolveTarget, caption, setCaption, language, onSent }) => {
  const { t } = useLanguage();
  const { handoff, setHandoff } = usePhotoCheckHandoff();
  const { sendPhotos, sending } = useSendThreadPhotos(resolveTarget, language, onSent);
  const preview = useMemo(() => (handoff?.photo ? URL.createObjectURL(handoff.photo) : null), [handoff?.photo]);

  useEffect(() => () => {
    if (preview) URL.revokeObjectURL(preview);
  }, [preview]);
  // The summary goes into the composer once, when the check arrives.
  useEffect(() => {
    if (handoff?.text) setCaption(handoff.text);
  }, [handoff?.text, setCaption]);

  if (!handoff?.photo) return null;
  const photo = handoff.photo;

  const send = async () => {
    if (await sendPhotos([photo], caption)) {
      setCaption('');
      setHandoff(null);
    }
  };

  return (
    <div className="mx-3 mt-3 p-3 rounded-lg border border-emerald-500/30 bg-emerald-500/5 flex items-center gap-3">
      {preview && <img src={preview} alt={t('chat_check_photo_alt', { defaultValue: 'The photo you checked' })} className="w-14 h-14 rounded-md object-cover shrink-0" />}
      <div className="min-w-0 flex-1">
        <p className="flex items-center gap-1.5 text-sm font-medium text-slate-900 dark:text-theme-text-primary">
          <Leaf className="w-4 h-4 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
          {t('chat_check_title', { defaultValue: 'Your photo check' })}
        </p>
        <p className="text-xs text-slate-600 dark:text-theme-text-secondary">
          {t('chat_check_hint', { defaultValue: 'The photo goes with the message below. Change the message if you like, then send.' })}
        </p>
      </div>
      <button type="button" className={PRIMARY_BUTTON} onClick={() => void send()} disabled={sending}>
        {sending ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <Send className="w-4 h-4" aria-hidden="true" />}
        {t('chat_check_send', { defaultValue: 'Send to my officer' })}
      </button>
      <button
        type="button"
        className={SECONDARY_BUTTON}
        onClick={() => {
          setHandoff(null);
          setCaption('');
        }}
        disabled={sending}
        aria-label={t('chat_check_discard', { defaultValue: 'Do not send this check' })}
      >
        <X className="w-4 h-4" aria-hidden="true" />
      </button>
    </div>
  );
};
