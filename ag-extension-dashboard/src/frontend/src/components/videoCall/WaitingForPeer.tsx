import { Loader2 } from 'lucide-react';
import { useLanguage } from '@/lib/LanguageContext';
import { CALL_STAGE } from './callStyles';

/** The empty tile until the other person joins: who we wait for, and how they arrive. */
export function WaitingForPeer({ isHost }: { isHost: boolean }) {
  const { t } = useLanguage();
  return (
    <div className={`${CALL_STAGE} border border-dashed border-white/[0.14]`} role="status">
      <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 p-6 text-center">
        <Loader2 className="w-6 h-6 text-emerald-400 animate-spin motion-reduce:animate-none" aria-hidden="true" />
        <p className="text-sm font-medium">
          {isHost
            ? t('call_waiting_farmer', { defaultValue: 'Waiting for the farmer to join' })
            : t('call_waiting_host', { defaultValue: 'Waiting for your extension officer' })}
        </p>
        <p className="text-xs text-slate-300 max-w-xs leading-5">
          {isHost
            ? t('call_waiting_farmer_hint', { defaultValue: 'They appear here once they open the link and press “Join call”.' })
            : t('call_waiting_host_hint', { defaultValue: 'Your officer appears here when they start the call.' })}
        </p>
      </div>
    </div>
  );
}
