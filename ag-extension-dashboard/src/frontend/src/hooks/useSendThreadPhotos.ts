import { useState } from 'react';
import toast from 'react-hot-toast';
import { sendThreadMessage } from '@/api/chatbotService';
import { uploadFile } from '@/api/uploadService';
import { getApiErrorMessage } from '@/lib/apiError';
import { useLanguage } from '@/lib/LanguageContext';
import type { PhotoTarget } from '@/components/chat/ChatPhotoButton';
import type { ShareRef } from '@ag-extension/shared/api';

export const MAX_THREAD_PHOTOS = 4;

/**
 * Sends photos into a farmer–officer thread as one message with a caption: uploaded under
 * the thread's farmer first. Returns whether it was sent; failures are shown as a toast.
 */
export function useSendThreadPhotos(
  resolveTarget: () => Promise<PhotoTarget>,
  language: string | undefined,
  onSent: (conversationId: string) => void | Promise<void>,
) {
  const { t } = useLanguage();
  const [sending, setSending] = useState(false);

  /** `share`: a photo check or answer that goes with the photos as a card. */
  const sendPhotos = async (files: File[], caption: string, share?: ShareRef | null): Promise<boolean> => {
    if (files.length === 0) return false;
    if (files.length > MAX_THREAD_PHOTOS) {
      toast.error(t('chat_photo_too_many', { defaultValue: 'Send at most {max} photos at a time', max: MAX_THREAD_PHOTOS }));
      return false;
    }
    setSending(true);
    try {
      const target = await resolveTarget();
      const uploads = await Promise.all(files.map(file => uploadFile(file, target.farmerId)));
      const ids = uploads.map(upload => upload.id).filter((id): id is string => Boolean(id));
      await sendThreadMessage(target.conversationId, caption.trim(), language, ids, undefined, undefined, share);
      await onSent(target.conversationId);
      return true;
    } catch (error) {
      console.error('Sending a photo failed:', error);
      toast.error(getApiErrorMessage(error, t('chat_photo_failed', { defaultValue: 'The photo could not be sent. Try again.' })));
      return false;
    } finally {
      setSending(false);
    }
  };

  return { sendPhotos, sending };
}
