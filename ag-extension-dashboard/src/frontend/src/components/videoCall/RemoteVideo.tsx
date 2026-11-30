import React, { useEffect, useRef } from 'react';
import { ScanSearch } from 'lucide-react';
import { useLanguage } from '@/lib/LanguageContext';
import { captureFrame } from './captureFrame';

interface RemoteVideoProps {
  stream: MediaStream;
  peerId: string;
  /** Officers and administrators can check what the other person's camera shows. */
  onCheckFrame?: (frame: string) => void;
  checking?: boolean;
}

/** The other person's camera in a call, with "Check this frame" for those who may check crops. */
export function RemoteVideo({ stream, peerId, onCheckFrame, checking = false }: RemoteVideoProps) {
  const { t } = useLanguage();
  const videoRef = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    if (videoRef.current && stream) {
      if (videoRef.current.srcObject !== stream) {
        videoRef.current.srcObject = stream;
      }
      videoRef.current.play().catch(() => {});
    }
  }, [stream]);

  const checkFrame = () => {
    const frame = videoRef.current ? captureFrame(videoRef.current) : null;
    if (frame && onCheckFrame) onCheckFrame(frame);
  };

  return (
    <div className="relative bg-gray-800 rounded-lg overflow-hidden aspect-video w-full flex items-center justify-center border border-gray-700/50 shadow-md">
      <video
        ref={el => {
          videoRef.current = el;
          if (el && stream && el.srcObject !== stream) {
            el.srcObject = stream;
            el.play().catch(() => {});
          }
        }}
        autoPlay
        playsInline
        className="w-full h-full object-cover"
      />
      <div className="absolute bottom-2 start-2 bg-black/60 backdrop-blur-sm text-white px-2.5 py-1 rounded-md text-xs font-medium flex items-center gap-1.5 shadow">
        <span className="w-2 h-2 rounded-full bg-emerald-400" />
        <span>{peerId.slice(0, 8)}</span>
      </div>
      {onCheckFrame && (
        <button
          type="button"
          onClick={checkFrame}
          disabled={checking}
          className="absolute top-2 end-2 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-emerald-600 hover:bg-emerald-500 disabled:opacity-60 text-white text-xs font-medium shadow"
        >
          <ScanSearch className="w-4 h-4" aria-hidden="true" />
          {checking ? t('frame_check_checking', { defaultValue: 'Checking…' }) : t('frame_check_button', { defaultValue: 'Check this frame' })}
        </button>
      )}
    </div>
  );
}
