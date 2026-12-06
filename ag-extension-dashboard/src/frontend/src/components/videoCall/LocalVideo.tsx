import { useEffect, useRef } from 'react';
import { useLanguage } from '@/lib/LanguageContext';
import { CALL_STAGE } from './callStyles';
import { NameTag } from './NameTag';

interface LocalVideoProps {
  stream: MediaStream | null;
  cameraOn: boolean;
  userName: string;
  isRecording: boolean;
}

/** Your own camera in the call, mirrored as a mirror would show you, with a recording badge while you record. */
export function LocalVideo({ stream, cameraOn, userName, isRecording }: LocalVideoProps) {
  const { t } = useLanguage();
  const videoRef = useRef<HTMLVideoElement | null>(null);

  // Turning the camera back on mounts a new video element, which autoPlay starts once it has the stream.
  useEffect(() => {
    const video = videoRef.current;
    if (video && stream && video.srcObject !== stream) video.srcObject = stream;
  }, [stream, cameraOn]);

  return (
    <div className={CALL_STAGE}>
      {stream && cameraOn ? (
        <video ref={videoRef} autoPlay muted playsInline className="w-full h-full object-cover -scale-x-100" />
      ) : (
        <div className="absolute inset-0 flex items-center justify-center">
          <span className="w-16 h-16 rounded-full bg-slate-800 flex items-center justify-center text-2xl font-medium" aria-hidden="true">
            {(userName.trim().charAt(0) || '?').toUpperCase()}
          </span>
        </div>
      )}
      {isRecording && (
        <span className="absolute top-3 start-3 inline-flex items-center gap-1.5 rounded-md bg-red-600 px-2.5 py-1 text-xs font-medium" role="status">
          <span className="w-2 h-2 rounded-full bg-white animate-pulse motion-reduce:animate-none" aria-hidden="true" />
          {t('call_recording', { defaultValue: 'Recording your camera and mic' })}
        </span>
      )}
      <NameTag name={t('video_you', { defaultValue: 'You' })} live={cameraOn} />
    </div>
  );
}
