import { useState } from 'react';
import { analyzePlantImage } from '@/api/diseaseService';
import type { ImageAnalysisData } from '@/pages/diagnostics/PhotoResult';

export type FrameCheckState =
  | { status: 'idle' }
  | { status: 'checking'; frame: string }
  | { status: 'done'; frame: string; result: ImageAnalysisData }
  | { status: 'failed'; frame: string; reason: 'upgrade' | 'limit' | 'unavailable' | 'error'; message?: string };

interface ApiFailure { response?: { status?: number; data?: { upgradeRequired?: boolean; limitReached?: boolean; error?: string } } }

const UNAVAILABLE = 'Analysis was unavailable; do not treat this as a diagnosis';

/**
 * Checks a still from a video call with the same photo check as Disease diagnosis. Each
 * successful check uses one photo check from the plan of the person who pressed the button
 * (the server meters it); a plan without photo checks gets "upgrade", a used-up one "limit".
 */
export function useFrameCheck(farmerId?: string) {
  const [state, setState] = useState<FrameCheckState>({ status: 'idle' });

  const check = async (frame: string) => {
    setState({ status: 'checking', frame });
    try {
      const res = await analyzePlantImage(frame, undefined, { farmerId, capturedFrom: 'video_call' });
      if (!res.success) {
        setState({ status: 'failed', frame, reason: 'error' });
      } else if (res.data.recommendations.includes(UNAVAILABLE)) {
        setState({ status: 'failed', frame, reason: 'unavailable' });
      } else {
        setState({ status: 'done', frame, result: res.data });
      }
    } catch (error: unknown) {
      const data = (error as ApiFailure).response?.data;
      const reason = data?.upgradeRequired ? 'upgrade' : data?.limitReached ? 'limit' : 'error';
      if (reason === 'error') console.error('Frame check failed:', error);
      setState({ status: 'failed', frame, reason, message: data?.error });
    }
  };

  return { state, check, close: () => setState({ status: 'idle' }) };
}
