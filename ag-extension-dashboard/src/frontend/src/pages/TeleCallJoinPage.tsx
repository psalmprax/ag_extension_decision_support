import React, { useState } from 'react';
import { Link, Navigate, useLocation, useParams } from 'react-router-dom';
import { Video, AlertCircle } from 'lucide-react';
import { VideoCall } from '@/components/VideoCall';
import { useAppStore } from '@/store/useAppStore';
import { hasAuthSession } from '@/hooks/useAppAuth';
import { lacksPaidAccess } from '@/lib/planAccess';
import { useLanguage } from '@/lib/LanguageContext';
import { CALL_MUTED, CALL_TEXT } from '@/components/videoCall/callStyles';

const PAGE = 'min-h-screen bg-slate-100 dark:bg-theme-bg-secondary flex items-center justify-center p-3 sm:p-4';
const CARD = 'w-full rounded-2xl bg-white dark:bg-theme-bg-primary border border-slate-900/[0.08] dark:border-white/[0.08] shadow-xl';

const ROOM_ID_PATTERN = /^[a-zA-Z0-9_-]{3,64}$/;

/**
 * Farmer-facing entry point for tele-agronomy calls. The extension officer
 * shares an invite link of the form /tele-call/<roomId>; the farmer opens it,
 * signs in if needed, and joins the live WebRTC room as a guest.
 */
export function TeleCallJoinPage() {
  const { t } = useLanguage();
  const { roomId } = useParams<{ roomId: string }>();
  const location = useLocation();
  const user = useAppStore(s => s.user);
  const [inCall, setInCall] = useState(false);

  if (!roomId || !ROOM_ID_PATTERN.test(roomId)) {
    return (
      <div className={PAGE}>
        <div className={`${CARD} max-w-md p-6 text-center space-y-3`} role="alert">
          <AlertCircle className="w-8 h-8 text-amber-500 mx-auto" aria-hidden="true" />
          <h1 className={`text-lg font-medium ${CALL_TEXT}`}>{t('ui_tele_call_join_page_invalid_call_link')}</h1>
          <p className={`text-sm leading-6 ${CALL_MUTED}`}>{t('ui_tele_call_join_page_this_tele_agronomy_link_is_malformed')}</p>
        </div>
      </div>
    );
  }

  // Socket signaling requires an authenticated session; farmers sign in with
  // their own account, then return straight back to this join screen. A remembered user whose
  // session has lapsed (it lasts a week) signs in too: the call could not connect without one.
  if (!user || !hasAuthSession()) {
    return <Navigate to="/login" state={{ from: location.pathname }} replace />;
  }

  const name = `${user.firstName ?? ''} ${user.lastName ?? ''}`.trim();
  // Shown full screen, without the app's menus: the way back to where the farmer talks to their
  // officer, or home for anyone else and for a farmer whose plan leaves the officer chat locked.
  const toOfficer = user.role === 'farmer' && !lacksPaidAccess(user, 'chat');
  const back = toOfficer ? { to: '/my-officer', label: t('nav_officerchat') } : { to: '/dashboard', label: t('nav_home') };
  return (
    <div className={PAGE}>
      <div className={`${CARD} max-w-4xl overflow-hidden`}>
        <header className="flex items-center gap-3 px-4 sm:px-5 py-3.5 border-b border-slate-900/[0.08] dark:border-white/[0.08]">
          <span className="w-9 h-9 shrink-0 rounded-lg bg-emerald-50 dark:bg-emerald-500/[0.12] text-emerald-700 dark:text-emerald-300 flex items-center justify-center">
            <Video className="w-[18px] h-[18px]" aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <h1 className={`text-base font-medium leading-6 ${CALL_TEXT}`}>{t('call_window_title', { defaultValue: 'Video call' })}</h1>
            {name && <p className={`text-sm truncate ${CALL_MUTED}`}>{t('call_joining_as', { defaultValue: 'Joining as {name}', name })}</p>}
          </div>
          {/* Hidden during the call: one tap would leave it. */}
          {!inCall && <Link
            to={back.to}
            className="ms-auto shrink-0 inline-flex items-center h-10 px-3 rounded-lg text-sm font-medium text-emerald-700 dark:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-500/[0.12]"
          >
            {back.label}
          </Link>}
        </header>
        <VideoCall roomId={roomId} userId={user.id} userName={name || t('call_participant', { defaultValue: 'Participant' })} isHost={false} onInCallChange={setInCall} />
      </div>
    </div>
  );
}

export default TeleCallJoinPage;
