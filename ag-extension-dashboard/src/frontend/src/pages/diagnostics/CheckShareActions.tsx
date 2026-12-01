import React from 'react';
import { MessageSquare } from 'lucide-react';
import { cleanDiagnosisLabel, labelInSentence, type ShareRef } from '@ag-extension/shared/api';
import type { DiseaseDiagnosis } from '../../api/diseaseService';
import { useLanguage } from '@/lib/LanguageContext';
import { useAppStore } from '@/store/useAppStore';
import { photoFile, useChatShare, type PendingShare } from '@/store/chatShare';
import { ShareActions } from '@/components/share/ShareActions';
import { PRIMARY_BUTTON } from '@/components/ui/controlStyles';
import { checkShareTexts } from './checkShareTexts';

interface CheckShareActionsProps {
  /** A photo check (the photo goes with it) or a symptom check. */
  source: 'photo' | 'symptoms';
  isFarmer: boolean;
  crop: string;
  likeliest?: DiseaseDiagnosis;
  /** The plant health, in the reader's language. */
  health: string;
  imagePreview: string | null;
  /** The saved check (its report or history id); without it the photo and message still go. */
  shareId?: string;
}

/**
 * Sharing a photo or symptom check. A farmer takes it to My officer (with the photo) as their
 * main next step; staff send it to a farmer's chat, with its card, or open the SMS page with a
 * short text. Nothing is shown when there is nothing to send.
 */
export const CheckShareActions: React.FC<CheckShareActionsProps> = ({ source, isFarmer, crop, likeliest, health, imagePreview, shareId }) => {
  const { t } = useLanguage();
  const setActiveTab = useAppStore(s => s.setActiveTab);
  const setPending = useChatShare(s => s.setPending);
  const cropName = crop || t('diag_my_crop', { defaultValue: 'crop' });
  const disease = likeliest ? labelInSentence(cleanDiagnosisLabel(likeliest.disease)) : '';
  const percent = likeliest ? Math.round(likeliest.confidence * 100) : 0;
  const ref: ShareRef | null = shareId ? { kind: 'diagnosis', id: shareId } : null;
  const texts = checkShareTexts(t, { source, crop: cropName, disease, percent, health });
  const pending = async (text: string): Promise<PendingShare> => ({ ref, title: texts.title, text, photo: await photoFile(imagePreview) });
  if (!ref && !imagePreview) return null;

  if (isFarmer) {
    const handOver = async () => {
      setPending(await pending(texts.officer));
      setActiveTab('officerchat');
    };
    return (
      <button type="button" className={`${PRIMARY_BUTTON} w-full justify-center`} onClick={() => void handOver()}>
        <MessageSquare className="w-4 h-4" aria-hidden="true" />
        {t('diag_ask_my_officer', { defaultValue: 'Ask my officer about this' })}
      </button>
    );
  }
  return <ShareActions prepare={() => pending(texts.message)} smsText={texts.sms} />;
};
