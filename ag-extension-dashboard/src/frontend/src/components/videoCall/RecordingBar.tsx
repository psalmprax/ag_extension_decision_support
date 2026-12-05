import { Download } from 'lucide-react';
import { useLanguage } from '@/lib/LanguageContext';

/** After a recording: a download of your own camera's recording (the farmer's video is not in it). */
export function RecordingBar({ recordedUrl, roomId }: { recordedUrl: string; roomId: string }) {
  const { t } = useLanguage();
  return (
    <div className="flex items-center justify-between gap-3 px-4 py-2.5 bg-slate-950 border-t border-white/[0.08]">
      <span className="text-sm text-slate-300">{t('call_recording_ready', { defaultValue: 'Your camera recording is ready' })}</span>
      <a
        href={recordedUrl}
        download={`consultation-${roomId}-${Date.now()}.webm`}
        className="inline-flex items-center gap-1.5 h-9 px-3 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-300"
      >
        <Download className="w-4 h-4" aria-hidden="true" />
        {t('video_download_recording', { defaultValue: 'Download' })}
      </a>
    </div>
  );
}
