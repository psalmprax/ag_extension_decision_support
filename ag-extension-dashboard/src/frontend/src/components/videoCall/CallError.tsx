import { AlertTriangle, RotateCcw } from 'lucide-react';
import { useLanguage } from '@/lib/LanguageContext';
import { CALL_MUTED, CALL_PANEL, CALL_SECONDARY, CALL_TEXT } from './callStyles';

/** A browser's refusal of the camera or microphone, as the browsers word it. */
const BLOCKED = /permission denied|notallowed|not allowed|denied permission/i;
/** The camera exists but another app (or tab) holds it, as the browsers word it. */
const BUSY = /notreadable|could not start (video|audio) source|device in use|trackstart/i;

/** Why the call could not start or join, in plain words where we know the cause, with a retry. */
export function CallError({ error, onRetry }: { error: string; onRetry: () => void }) {
  const { t } = useLanguage();
  const message = BLOCKED.test(error)
    ? t('call_camera_blocked', { defaultValue: 'Your browser blocked the camera or microphone. Allow them for this site, then try again.' })
    : BUSY.test(error)
      ? t('call_camera_busy', { defaultValue: 'Another app is using your camera or microphone. Close it, then try again.' })
      : error;
  return (
    <div className="p-4 sm:p-5">
      <div className={`${CALL_PANEL} p-5 flex flex-col items-center gap-3 text-center`} role="alert">
        <AlertTriangle className="w-6 h-6 text-amber-500" aria-hidden="true" />
        <h3 className={`text-base font-medium ${CALL_TEXT}`}>{t('call_error_title', { defaultValue: "The call couldn't start" })}</h3>
        <p className={`text-sm max-w-md ${CALL_MUTED}`}>{message}</p>
        <button type="button" onClick={onRetry} className={CALL_SECONDARY}>
          <RotateCcw className="w-4 h-4" aria-hidden="true" />
          {t('video_try_again', { defaultValue: 'Try again' })}
        </button>
      </div>
    </div>
  );
}
