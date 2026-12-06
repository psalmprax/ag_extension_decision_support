import React from 'react';
import { Circle, LogOut, Mic, MicOff, PhoneOff, Square, Video, VideoOff } from 'lucide-react';
import { useLanguage } from '@/lib/LanguageContext';
import { cn } from '@/lib/cn';
import { CALL_CONTROL } from './callStyles';

interface CallControlsProps {
  isHost: boolean;
  inCallCount: number;
  micOn: boolean;
  cameraOn: boolean;
  isRecording: boolean;
  onToggleMic: () => void;
  onToggleCamera: () => void;
  onToggleRecording: () => void;
  /** The host ends the call for everyone; anyone else leaves it. */
  onFinish: () => void;
}

const NEUTRAL = 'bg-white/[0.1] hover:bg-white/[0.18] text-white';
const OFF = 'bg-white text-slate-900 hover:bg-slate-200';
const DANGER = 'bg-red-600 hover:bg-red-700 text-white';

/** A round control named by what pressing it does ("Unmute"), spoken and shown on hover. */
function Control({ label, className, onClick, children }: {
  label: string;
  className: string;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button type="button" onClick={onClick} aria-label={label} title={label} className={cn(CALL_CONTROL, className)}>
      {children}
    </button>
  );
}

/** The bar under the call: who's in it, microphone, camera, recording, and end or leave. */
export function CallControls(props: CallControlsProps) {
  const { t } = useLanguage();
  const { isHost, micOn, cameraOn, isRecording } = props;
  const finishLabel = isHost ? t('call_end', { defaultValue: 'End call for everyone' }) : t('call_leave', { defaultValue: 'Leave call' });
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 bg-slate-950 border-t border-white/[0.08]">
      <span className="text-sm text-slate-300 tabular-nums">
        {t('video_in_call_count', { defaultValue: '{count} in call', count: props.inCallCount })}
      </span>
      <div className="flex items-center gap-2 sm:gap-3">
        <Control label={micOn ? t('video_mute', { defaultValue: 'Mute' }) : t('video_unmute', { defaultValue: 'Unmute' })} className={micOn ? NEUTRAL : OFF} onClick={props.onToggleMic}>
          {micOn ? <Mic className="w-5 h-5" aria-hidden="true" /> : <MicOff className="w-5 h-5" aria-hidden="true" />}
        </Control>
        <Control label={cameraOn ? t('call_turn_camera_off', { defaultValue: 'Turn camera off' }) : t('call_turn_camera_on', { defaultValue: 'Turn camera on' })} className={cameraOn ? NEUTRAL : OFF} onClick={props.onToggleCamera}>
          {cameraOn ? <Video className="w-5 h-5" aria-hidden="true" /> : <VideoOff className="w-5 h-5" aria-hidden="true" />}
        </Control>
        <Control label={isRecording ? t('video_stop_recording', { defaultValue: 'Stop recording' }) : t('call_record', { defaultValue: 'Record your camera and mic' })} className={isRecording ? DANGER : NEUTRAL} onClick={props.onToggleRecording}>
          {isRecording ? <Square className="w-4 h-4" aria-hidden="true" /> : <Circle className="w-5 h-5" aria-hidden="true" />}
        </Control>
        <Control label={finishLabel} className={`${DANGER} w-14`} onClick={props.onFinish}>
          {isHost ? <PhoneOff className="w-5 h-5" aria-hidden="true" /> : <LogOut className="w-5 h-5" aria-hidden="true" />}
        </Control>
      </div>
    </div>
  );
}
