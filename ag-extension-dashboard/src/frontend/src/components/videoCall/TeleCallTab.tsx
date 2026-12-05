import { Video } from 'lucide-react';
import { useLanguage } from '@/lib/LanguageContext';
import { useAppStore } from '@/store/useAppStore';
import { useDemoMode } from '@/demo';
import { isMapCallAllowed } from '@/lib/mapChatPolicy';
import { CALL_PRIMARY } from './callStyles';

const STEPS = [
  { key: 'telecall_step_start', english: 'Start the call and check your camera' },
  { key: 'telecall_step_send', english: 'Send the farmer the link' },
  { key: 'telecall_step_join', english: 'They join from their phone' },
] as const;

/**
 * The AI panel's video call tab. Staff who may call farmers start a call here; a farmer is told
 * how calls reach them, since their officer starts the call and sends the link.
 */
export function TeleCallTab({ onStartCall }: { onStartCall: () => void }) {
  const { t } = useLanguage();
  const { isDemo } = useDemoMode();
  const canHost = isMapCallAllowed(useAppStore(s => s.user?.role), isDemo);

  if (!canHost) {
    return (
      <section className="rounded-xl border border-white/[0.08] bg-slate-900 p-5 space-y-2">
        <h4 className="text-base font-medium text-white">{t('telecall_title_farmer', { defaultValue: 'Video calls with your officer' })}</h4>
        <p className="text-sm leading-6 text-slate-300">
          {t('telecall_intro_farmer', { defaultValue: 'Your extension officer starts video calls. When they send you a link, open it to join from this phone.' })}
        </p>
      </section>
    );
  }

  return (
    <section className="rounded-xl border border-white/[0.08] bg-slate-900 p-5 space-y-4">
      <div className="space-y-1">
        <h4 className="text-base font-medium text-white">{t('telecall_title_officer', { defaultValue: 'Video call a farmer' })}</h4>
        <p className="text-sm leading-6 text-slate-300">
          {t('telecall_intro_officer', { defaultValue: 'See the crop live while you talk.' })}
        </p>
      </div>
      <ol className="space-y-2.5">
        {STEPS.map(({ key, english }, index) => (
          <li key={key} className="flex items-center gap-3 text-sm text-slate-200">
            <span className="w-7 h-7 shrink-0 rounded-full bg-white/[0.06] border border-white/[0.08] flex items-center justify-center text-xs tabular-nums text-slate-300" aria-hidden="true">
              {index + 1}
            </span>
            <span>{t(key, { defaultValue: english })}</span>
          </li>
        ))}
      </ol>
      <button type="button" onClick={onStartCall} className={`${CALL_PRIMARY} w-full`}>
        <Video className="w-4 h-4" aria-hidden="true" />
        {t('telecall_start', { defaultValue: 'Start a call' })}
      </button>
    </section>
  );
}
