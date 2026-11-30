import React from 'react';
import { motion } from 'framer-motion';
import { Link2, X } from 'lucide-react';
import { VideoCall } from '../VideoCall';
import { useLanguage } from '@/lib/LanguageContext';
import { copyWithToast } from '@/lib/copyText';

interface FarmerVideoCallModalProps {
  farmerId: string;
  radiusClass: string;
  userId: string;
  userName: string;
  onClose: () => void;
}

/** A video call with one farmer, over the farmer's record: invite link, close, and the call (frame checks recorded for this farmer). */
export const FarmerVideoCallModal: React.FC<FarmerVideoCallModalProps> = ({ farmerId, radiusClass, userId, userName, onClose }) => {
  const { t } = useLanguage();
  return (
    <motion.div
      key="video-call-overlay"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-slate-900/[0.04] dark:bg-black/40 backdrop-blur-md"
    >
      <div className={`w-full max-w-4xl max-h-[90vh] overflow-hidden relative ${radiusClass} border border-slate-900/[0.08] dark:border-white/[0.08] shadow-2xl`}>
        <button
          onClick={() => {
            const inviteLink = `${window.location.origin}/tele-call/farmer-${farmerId}`;
            void copyWithToast(inviteLink, 'Invite link copied — share it with the farmer to join this call.');
          }}
          className="absolute top-4 end-16 z-[110] px-3 py-2 bg-slate-900/[0.04] dark:bg-black/40 hover:bg-black/70 text-slate-900 dark:text-theme-text-primary text-xs font-medium rounded-xl backdrop-blur-md transition-all flex items-center gap-1.5"
        >
          <Link2 className="w-4 h-4" />
          {t('ui_farmer_detail_panel_invite')}
        </button>
        <button
          onClick={onClose}
          aria-label="Close video call"
          className="absolute top-4 end-4 z-[110] p-2 bg-slate-900/[0.04] dark:bg-black/40 hover:bg-black/70 text-slate-900 dark:text-theme-text-primary rounded-xl backdrop-blur-md transition-all"
        >
          <X className="w-6 h-6" />
        </button>
        <div className="overflow-y-auto max-h-[85vh]">
          <VideoCall roomId={`farmer-${farmerId}`} farmerId={farmerId} userId={userId} userName={userName} isHost={true} onEnd={onClose} />
        </div>
      </div>
    </motion.div>
  );
};
