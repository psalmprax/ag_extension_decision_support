import React, { useEffect, useRef } from 'react';
import { Camera, CameraOff, Loader2, Video } from 'lucide-react';
import { useLanguage } from '@/lib/LanguageContext';
import { useCameraCheck, type CameraCheckStatus } from './useCameraCheck';
import { CALL_PRIMARY, CALL_SECONDARY, CALL_STAGE } from './callStyles';

interface PreCallViewProps {
  isHost: boolean;
  isJoining: boolean;
  onStart: () => void;
  /** The call's own camera once Start has opened it, shown until the call connects. */
  liveStream?: MediaStream | null;
  /** Shown beside the camera for the host: the invite panel. */
  invite?: React.ReactNode;
}

/** Before the call: a real camera and microphone check, then Start (host) or Join (farmer). */
export function PreCallView({ isHost, isJoining, onStart, liveStream = null, invite }: PreCallViewProps) {
  const { t } = useLanguage();
  const camera = useCameraCheck();
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const startRef = useRef<HTMLButtonElement | null>(null);
  const shown = liveStream ?? camera.stream;

  // The check button goes away once the camera is on; keyboard focus moves to the next step
  // instead of falling out of the window.
  useEffect(() => {
    if (camera.status === 'on' && (!document.activeElement || document.activeElement === document.body)) startRef.current?.focus();
  }, [camera.status]);

  // A muted, inline video with autoPlay starts by itself once it has a stream.
  useEffect(() => {
    if (videoRef.current && shown) videoRef.current.srcObject = shown;
  }, [shown]);

  // The call opens the devices itself, so the preview lets go of them first.
  const begin = () => {
    camera.stop();
    onStart();
  };

  const startLabel = isHost
    ? isJoining ? t('video_starting', { defaultValue: 'Starting…' }) : t('call_start', { defaultValue: 'Start call' })
    : isJoining ? t('video_joining', { defaultValue: 'Joining…' }) : t('video_join_call', { defaultValue: 'Join call' });

  // Always in the page, so a screen reader hears the check start and the camera come on.
  const announcement = shown
    ? t('call_camera_on', { defaultValue: 'Camera and mic are on' })
    : camera.status === 'asking'
      ? t('call_camera_asking', { defaultValue: 'Allow the camera and microphone in your browser' })
      : '';

  return (
    <div className={`grid gap-4 p-4 sm:p-5 ${invite ? 'md:grid-cols-[minmax(0,1.45fr)_minmax(0,1fr)]' : ''}`}>
      <p role="status" aria-live="polite" className="sr-only">{announcement}</p>
      <div className="flex flex-col gap-3">
        <div className={CALL_STAGE}>
          {shown ? (
            <>
              <video ref={videoRef} autoPlay muted playsInline className="w-full h-full object-cover -scale-x-100" />
              <span className="absolute bottom-3 start-3 inline-flex items-center gap-1.5 rounded-md bg-black/60 px-2.5 py-1 text-xs font-medium">
                <span className="w-2 h-2 rounded-full bg-emerald-400" aria-hidden="true" />
                {t('call_camera_on', { defaultValue: 'Camera and mic are on' })}
              </span>
            </>
          ) : (
            <CameraPrompt status={camera.status === 'on' ? 'off' : camera.status} onCheck={() => void camera.start()} />
          )}
        </div>
        <button ref={startRef} type="button" onClick={begin} disabled={isJoining} className={`${CALL_PRIMARY} w-full`}>
          {isJoining ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <Video className="w-4 h-4" aria-hidden="true" />}
          {startLabel}
        </button>
      </div>
      {invite}
    </div>
  );
}

/** The stage before the preview is on: an offer to check, the browser's prompt, or why it can't. */
function CameraPrompt({ status, onCheck }: { status: Exclude<CameraCheckStatus, 'on'>; onCheck: () => void }) {
  const { t } = useLanguage();
  const problem =
    status === 'blocked'
      ? t('call_camera_blocked', { defaultValue: 'Your browser blocked the camera or microphone. Allow them for this site, then try again.' })
      : status === 'busy'
        ? t('call_camera_busy', { defaultValue: 'Another app is using your camera or microphone. Close it, then try again.' })
      : status === 'unavailable'
        ? t('call_camera_unavailable', { defaultValue: "This browser can't use a camera here. Video calls need a camera and a secure (https) page." })
        : null;
  return (
    <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 p-6 text-center">
      {problem ? <CameraOff className="w-7 h-7 text-amber-300" aria-hidden="true" /> : <Camera className="w-7 h-7 text-slate-400" aria-hidden="true" />}
      <p className="text-sm text-slate-200 max-w-xs" role={problem ? 'alert' : undefined}>
        {problem ?? (status === 'asking'
          ? t('call_camera_asking', { defaultValue: 'Allow the camera and microphone in your browser' })
          : t('call_camera_off', { defaultValue: 'Your camera is off' }))}
      </p>
      {status !== 'asking' && (
        <button type="button" onClick={onCheck} className={CALL_SECONDARY}>
          <Camera className="w-4 h-4" aria-hidden="true" />
          {problem ? t('video_try_again', { defaultValue: 'Try again' }) : t('call_check_camera', { defaultValue: 'Check camera and mic' })}
        </button>
      )}
    </div>
  );
}
