import { useCallback, useEffect, useRef, useState } from 'react';

export type CameraCheckStatus = 'off' | 'asking' | 'on' | 'blocked' | 'busy' | 'unavailable';

/** Whether a getUserMedia failure means the person (or the browser for them) said no. */
const isBlocked = (error: unknown): boolean =>
  error instanceof DOMException && (error.name === 'NotAllowedError' || error.name === 'SecurityError');

/** Whether the camera exists but another app or tab is holding it. */
const isBusy = (error: unknown): boolean =>
  error instanceof DOMException && (error.name === 'NotReadableError' || error.name === 'TrackStartError');

function releaseStream(ref: { current: MediaStream | null }): void {
  ref.current?.getTracks().forEach(track => track.stop());
  ref.current = null;
}

/**
 * A camera and microphone check before a call: a real preview, so "check your camera" shows the
 * camera. The preview is released when the check stops or the screen goes away; the call then
 * opens the devices itself.
 */
export function useCameraCheck() {
  const [status, setStatus] = useState<CameraCheckStatus>('off');
  const [stream, setStream] = useState<MediaStream | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  // Each check gets a number. Stopping and closing move it on, so a camera the browser grants
  // after that is released at once instead of staying on with nothing on screen showing it.
  const requestRef = useRef(0);

  const stop = useCallback(() => {
    requestRef.current += 1;
    releaseStream(streamRef);
    setStream(null);
    setStatus(current => (current === 'on' || current === 'asking' ? 'off' : current));
  }, []);

  const start = useCallback(async () => {
    if (!navigator.mediaDevices?.getUserMedia) {
      setStatus('unavailable');
      return;
    }
    requestRef.current += 1;
    const request = requestRef.current;
    setStatus('asking');
    try {
      const preview = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
      if (request !== requestRef.current) {
        preview.getTracks().forEach(track => track.stop());
        return;
      }
      releaseStream(streamRef);
      streamRef.current = preview;
      setStream(preview);
      setStatus('on');
    } catch (error) {
      // A refusal that arrives after the check was stopped no longer describes anything on screen.
      if (request === requestRef.current) setStatus(isBlocked(error) ? 'blocked' : isBusy(error) ? 'busy' : 'unavailable');
    }
  }, []);

  useEffect(() => () => {
    requestRef.current += 1;
    releaseStream(streamRef);
  }, []);

  return { status, stream, start, stop };
}
