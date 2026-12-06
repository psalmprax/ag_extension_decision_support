import { PhoneOff } from 'lucide-react';
import { useLanguage } from '@/lib/LanguageContext';
import { CALL_MUTED, CALL_PANEL, CALL_TEXT } from './callStyles';

/** For the farmer, once the officer has ended the call: the link is finished. */
export function CallEnded() {
  const { t } = useLanguage();
  return (
    <div className="p-4 sm:p-5">
      <div className={`${CALL_PANEL} p-5 flex flex-col items-center gap-3 text-center`} role="status">
        <PhoneOff className="w-6 h-6 text-slate-500 dark:text-theme-text-muted" aria-hidden="true" />
        <h3 className={`text-base font-medium ${CALL_TEXT}`}>{t('call_ended_title', { defaultValue: 'The call has ended' })}</h3>
        <p className={`text-sm max-w-md ${CALL_MUTED}`}>
          {t('call_ended_farmer', { defaultValue: 'Your officer ended the call. If they call again, they will send you a new link.' })}
        </p>
      </div>
    </div>
  );
}
