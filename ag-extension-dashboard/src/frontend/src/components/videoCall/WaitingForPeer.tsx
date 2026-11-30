import React from 'react';
import { Users } from 'lucide-react';
import { useLanguage } from '@/lib/LanguageContext';

/** The empty tile until the other person joins the call. */
export const WaitingForPeer: React.FC<{ isHost: boolean; roomId: string }> = ({ isHost, roomId }) => {
  const { t } = useLanguage();
  return (
    <div className="relative bg-gray-800/80 border border-dashed border-gray-700/80 rounded-lg overflow-hidden aspect-video w-full flex flex-col items-center justify-center p-6 text-center shadow-inner">
      <div className="w-14 h-14 rounded-full bg-emerald-500/10 border border-emerald-500/30 flex items-center justify-center text-emerald-400 mb-3">
        <Users className="w-7 h-7" />
      </div>
      <p className="text-white font-medium text-sm sm:text-base">
        {t('video_waiting_others') || 'Waiting for others to join...'}
      </p>
      <p className="text-xs text-gray-400 mt-1.5 max-w-xs leading-relaxed">
        {isHost
          ? 'Your video feed is live. The participant will appear here as soon as they connect.'
          : 'Waiting for the host or other participants to join...'}
      </p>
      <div className="mt-3.5 inline-flex items-center gap-1.5 px-3 py-1 bg-gray-900/80 rounded-md text-xxs font-mono text-gray-300 border border-gray-700/80 shadow-sm">
        <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
        {t('ui_video_call_room')} {roomId}
      </div>
    </div>
  );
};
