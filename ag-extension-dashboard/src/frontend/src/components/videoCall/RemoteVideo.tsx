import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ScanSearch, Volume2 } from 'lucide-react';
import { useLanguage } from '@/lib/LanguageContext';
import { captureFrame } from './captureFrame';
import { CALL_STAGE } from './callStyles';
import { NameTag } from './NameTag';

interface RemoteVideoProps {
  stream: MediaStream;
  /** The person's name, as they gave it when they joined. */
  name: string;
  /** Whether their camera is on, as they last told the call; the name tag's dot shows it. */
  cameraOn?: boolean;
  /** Officers and administrators can check what the other person's camera shows. */
  onCheckFrame?: (frame: string) => void;
  checking?: boolean;
}

/** The other person's camera in a call, with "Check this frame" for those who may check crops. */
export function RemoteVideo({ stream, name, cameraOn = true, onCheckFrame, checking = false }: RemoteVideoProps) {
  const { t } = useLanguage();
  const videoRef = useRef<HTMLVideoElement | null>(null);
  // Phones often refuse to start a video with sound until the person taps the page.
  const [needsTap, setNeedsTap] = useState(false);

  const play = useCallback((video: HTMLVideoElement) => {
    video.play().then(
      () => setNeedsTap(false),
      (error: unknown) => {
        if (error instanceof DOMException && error.name === 'NotAllowedError') setNeedsTap(true);
        // AbortError only means a newer stream replaced this one; that one plays instead.
        else if (!(error instanceof DOMException && error.name === 'AbortError')) console.warn('The call video could not start:', error);
      },
    );
  }, []);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !stream) return;
    if (video.srcObject !== stream) video.srcObject = stream;
    play(video);
  }, [stream, play]);

  const checkFrame = () => {
    const frame = videoRef.current ? captureFrame(videoRef.current) : null;
    if (frame && onCheckFrame) onCheckFrame(frame);
  };

  return (
    <div className={CALL_STAGE}>
      <video
        ref={videoRef}
        autoPlay
        playsInline
        className="w-full h-full object-cover"
      />
      <NameTag name={name} live={cameraOn} />
      {needsTap && (
        <button
          type="button"
          onClick={() => { if (videoRef.current) play(videoRef.current); }}
          className="absolute inset-0 m-auto h-11 w-fit inline-flex items-center gap-2 px-4 rounded-lg bg-white text-slate-900 text-sm font-medium hover:bg-slate-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-300"
        >
          <Volume2 className="w-4 h-4" aria-hidden="true" />
          {t('call_tap_for_sound', { defaultValue: 'Tap to hear the call' })}
        </button>
      )}
      {onCheckFrame && (
        <button
          type="button"
          onClick={checkFrame}
          disabled={checking}
          className="absolute top-3 end-3 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-emerald-700 hover:bg-emerald-800 disabled:opacity-60 text-white text-xs font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-300"
        >
          <ScanSearch className="w-4 h-4" aria-hidden="true" />
          {checking ? t('frame_check_checking', { defaultValue: 'Checking…' }) : t('frame_check_button', { defaultValue: 'Check this frame' })}
        </button>
      )}
    </div>
  );
}
