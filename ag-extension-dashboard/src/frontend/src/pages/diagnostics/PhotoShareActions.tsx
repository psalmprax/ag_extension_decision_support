import React from 'react';
import { MessageSquare } from 'lucide-react';
import { cleanDiagnosisLabel, labelInSentence, type ShareRef } from '@ag-extension/shared/api';
import type { DiseaseDiagnosis } from '../../api/diseaseService';
import { useLanguage } from '@/lib/LanguageContext';
import { useAppStore } from '@/store/useAppStore';
import { photoFile, useChatShare, type PendingShare } from '@/store/chatShare';
import { ShareActions } from '@/components/share/ShareActions';
import { PRIMARY_BUTTON } from '@/components/ui/controlStyles';

interface PhotoShareActionsProps {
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
 * Sharing a photo check. A farmer takes it to My officer, with the photo, as their main next
 * step; staff send it to a farmer's chat, with its card, or open the SMS page with a short text.
 */
export const PhotoShareActions: React.FC<PhotoShareActionsProps> = ({ isFarmer, crop, likeliest, health, imagePreview, shareId }) => {
  const { t } = useLanguage();
  const setActiveTab = useAppStore(s => s.setActiveTab);
  const setPending = useChatShare(s => s.setPending);
  const cropName = crop || t('diag_my_crop', { defaultValue: 'crop' });
  const disease = likeliest ? labelInSentence(cleanDiagnosisLabel(likeliest.disease)) : '';
  const percent = likeliest ? Math.round(likeliest.confidence * 100) : 0;
  const ref: ShareRef | null = shareId ? { kind: 'diagnosis', id: shareId } : null;
  const title = likeliest
    ? t('share_title_photo_check_cause', { defaultValue: 'Photo check: {disease}', disease })
    : t('share_title_photo_check', { defaultValue: 'Photo check' });
  const pending = async (text: string): Promise<PendingShare> => ({ ref, title, text, photo: await photoFile(imagePreview) });

  if (isFarmer) {
    const text = likeliest
      ? t('diag_officer_message', {
          defaultValue: 'I checked a photo of my {crop}. The check says it may be {disease} ({percent}% sure). Can you confirm what it is?',
          crop: cropName, disease, percent,
        })
      : t('diag_officer_message_no_cause', {
          defaultValue: 'I checked a photo of my {crop}. The check found no clear cause (plant health: {health}). Can you take a look?',
          crop: cropName, health,
        });
    const handOver = async () => {
      setPending(await pending(text));
      setActiveTab('officerchat');
    };
    return (
      <button type="button" className={`${PRIMARY_BUTTON} w-full justify-center`} onClick={() => void handOver()}>
        <MessageSquare className="w-4 h-4" aria-hidden="true" />
        {t('diag_ask_my_officer', { defaultValue: 'Ask my officer about this' })}
      </button>
    );
  }

  const message = likeliest
    ? t('diag_share_message', {
        defaultValue: 'Here is what the photo check found on your {crop}: it may be {disease} ({percent}% sure). This is not confirmed yet. The steps to take are below.',
        crop: cropName, disease, percent,
      })
    : t('diag_share_message_no_cause', {
        defaultValue: 'Here is what the photo check found on your {crop}: no clear cause (plant health: {health}). The steps to take are below.',
        crop: cropName, health,
      });
  const sms = likeliest
    ? t('diag_share_sms', {
        defaultValue: 'Photo check on your {crop}: it may be {disease} ({percent}% sure), not confirmed yet. Please do not buy or use any spray or fertilizer until we have talked.',
        crop: cropName, disease, percent,
      })
    : t('diag_share_sms_no_cause', {
        defaultValue: 'Photo check on your {crop}: no clear cause found (plant health: {health}). Please do not buy or use any spray or fertilizer until we have talked.',
        crop: cropName, health,
      });
  return <ShareActions prepare={() => pending(message)} smsText={sms} />;
};
