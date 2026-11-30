import React, { useEffect } from 'react';
import { Camera, X } from 'lucide-react';
import { useLanguage } from '@/lib/LanguageContext';

const SHOW_FOR_MS = 15_000;

/**
 * Tells the person on camera that the other side took a still of their video to check a plant,
 * and that the still is kept with the result. It closes itself after a while.
 */
export const FrameCapturedNotice: React.FC<{ notice: { userName: string; at: string } | null; onClose: () => void }> = ({ notice, onClose }) => {
  const { t } = useLanguage();
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(onClose, SHOW_FOR_MS);
    return () => clearTimeout(timer);
  }, [notice, onClose]);
  if (!notice) return null;
  const who = notice.userName || t('frame_notice_someone', { defaultValue: 'The other person' });
  return (
    <div className="mx-4 mt-4 flex items-start gap-2 p-3 rounded-lg bg-emerald-500/15 border border-emerald-500/40 text-sm text-emerald-100" role="status" aria-live="polite">
      <Camera className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
      <p className="flex-1">
        {t('frame_notice_text', { defaultValue: '{name} took a picture of your video to check the plant. The picture is kept with the result.', name: who })}
      </p>
      <button type="button" onClick={onClose} className="p-0.5 rounded text-emerald-200 hover:text-white" aria-label={t('frame_notice_close', { defaultValue: 'Close this notice' })}>
        <X className="w-4 h-4" aria-hidden="true" />
      </button>
    </div>
  );
};
