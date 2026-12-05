import React, { useState } from 'react';
import { Video, X } from 'lucide-react';
import { useLanguage } from '@/lib/LanguageContext';
import { useAppStore } from '@/store/useAppStore';
import { Dialog, DialogTitle } from '@/components/ui/Dialog';
import { InvitePanel } from './InvitePanel';
import { CALL_MUTED, CALL_TEXT } from './callStyles';

const VideoCall = React.lazy(() => import('../VideoCall').then(m => ({ default: m.VideoCall })));

interface TeleCallWindowProps {
  /** The call's room, from useCallRooms(): kept when the window closes, so a sent link keeps working. */
  roomId: string;
  /** Who the call is with, when known; shown under the title. */
  withName?: string;
  /** The farmer, when known: frame checks are recorded against them. */
  farmerId?: string;
  /** Closing the window leaves the call; the farmer can stay and the officer can come back. */
  onClose: () => void;
  /** "End call for everyone": the room is finished and its link stops working. */
  onEnded: () => void;
  /**
   * For calls not tied to one farmer (the AI panel): closing the window ends the call for
   * everyone, so its link can never let one farmer into a later call with another.
   */
  endsOnClose?: boolean;
}

/**
 * The officer's video call window, the same wherever a call starts (the AI panel, the live
 * activity stream, a farmer's record): a camera check, the invite link, then the call.
 */
export function TeleCallWindow({ roomId, withName, farmerId, onClose, onEnded, endsOnClose = false }: TeleCallWindowProps) {
  const { t } = useLanguage();
  const user = useAppStore(s => s.user);
  const [inCall, setInCall] = useState(false);
  const userName = `${user?.firstName ?? ''} ${user?.lastName ?? ''}`.trim() || t('call_participant', { defaultValue: 'Participant' });
  // Where closing ends a live call for everyone, the button says so.
  const closeLabel = endsOnClose && inCall
    ? t('call_end', { defaultValue: 'End call for everyone' })
    : t('call_close', { defaultValue: 'Close video call' });

  // Escape and a click outside close the window before the call, but never hang up a live call:
  // during the call it closes only from its close button.
  const dismiss = inCall ? () => undefined : onClose;

  return (
    <Dialog open onClose={dismiss} size="4xl">
      <header className="flex items-center gap-3 px-4 sm:px-5 py-3.5 border-b border-slate-900/[0.08] dark:border-white/[0.08]">
        <span className="w-9 h-9 shrink-0 rounded-lg bg-emerald-50 dark:bg-emerald-500/[0.12] text-emerald-700 dark:text-emerald-300 flex items-center justify-center">
          <Video className="w-[18px] h-[18px]" aria-hidden="true" />
        </span>
        <div className="min-w-0 flex-1">
          <DialogTitle className={`text-base leading-6 ${CALL_TEXT}`}>
            {t('call_window_title', { defaultValue: 'Video call' })}
          </DialogTitle>
          {withName && (
            <p className={`text-sm break-words ${CALL_MUTED}`}>{t('call_with', { defaultValue: 'With {name}', name: withName })}</p>
          )}
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label={closeLabel}
          title={closeLabel}
          className="w-10 h-10 shrink-0 rounded-lg flex items-center justify-center text-slate-500 dark:text-theme-text-muted hover:bg-slate-100 dark:hover:bg-white/[0.06] hover:text-slate-900 dark:hover:text-theme-text-primary transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/70"
        >
          <X className="w-5 h-5" aria-hidden="true" />
        </button>
      </header>
      <React.Suspense fallback={<p className={`p-8 text-center text-sm ${CALL_MUTED}`}>{t('call_loading', { defaultValue: 'Loading the video call…' })}</p>}>
        <VideoCall
          roomId={roomId}
          farmerId={farmerId}
          userId={user?.id ?? 'host-user'}
          userName={userName}
          isHost
          onEnd={onEnded}
          onInCallChange={setInCall}
          endOnUnmount={endsOnClose}
          invite={<InvitePanel roomId={roomId} />}
        />
      </React.Suspense>
    </Dialog>
  );
}
