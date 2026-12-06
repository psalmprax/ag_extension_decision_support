import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { analyzePlantImage } from '@/api/diseaseService';
import { useAppStore } from '@/store/useAppStore';
import { RemoteVideo } from '../RemoteVideo';
import { FrameCheckPanel } from '../FrameCheckPanel';
import { useFrameCheck } from '../useFrameCheck';
import { FrameCapturedNotice } from '../FrameCapturedNotice';

vi.mock('@/api/diseaseService', () => ({ analyzePlantImage: vi.fn() }));
vi.mock('../captureFrame', () => ({ captureFrame: () => 'data:image/jpeg;base64,AAAA' }));
vi.mock('@/components/canvas-ui/DiseaseSaliencyCanvas', () => ({ DiseaseSaliencyCanvas: () => <div data-testid="saliency-canvas" /> }));

const provenance = {
  evidenceStatus: 'no_verified_source' as const, source: 'AI vision analysis', sourceUrl: null, sourceTimestamp: null,
  provider: null, model: null, generatedAt: '2026-11-29T05:00:00Z',
};
const result = {
  overallHealth: 'stressed', detectedCrop: 'maize', nutrientDeficiencies: [], recommendations: ['x'], stepKeys: ['monitor' as const],
  confidence: 0.6, reviewStatus: 'needs_expert_review' as const, provenance,
  diseases: [{ disease: 'Leaf rust', confidence: 0.6, reviewStatus: 'needs_expert_review' as const, provenance, safetyNotice: '', severity: 'mild' as const, description: 'Spots', symptoms: [], treatment: [], prevention: [] }],
};

// jsdom has no media playback; a call's video only needs play() to resolve here.
HTMLMediaElement.prototype.play = () => Promise.resolve();

afterEach(() => {
  vi.clearAllMocks();
  useAppStore.setState({ user: null });
});

describe('checking a frame of a video call', () => {
  it('offers "Check this frame" only when the viewer may check crops, and sends the still', () => {
    const onCheck = vi.fn();
    const stream = {} as MediaStream;
    const { rerender } = render(<RemoteVideo stream={stream} name="Alinafe Kachale" />);
    expect(screen.queryByRole('button', { name: 'Check this frame' })).not.toBeInTheDocument();
    rerender(<RemoteVideo stream={stream} name="Alinafe Kachale" onCheckFrame={onCheck} />);
    fireEvent.click(screen.getByRole('button', { name: 'Check this frame' }));
    expect(onCheck).toHaveBeenCalledWith('data:image/jpeg;base64,AAAA');
  });

  it('runs the photo check for the farmer on the call, marked as a video-call still', async () => {
    vi.mocked(analyzePlantImage).mockResolvedValueOnce({ success: true, data: result } as never);
    const { result: hook } = renderHook(() => useFrameCheck('farmer-9'));
    await act(() => hook.current.check('data:image/jpeg;base64,AAAA'));
    expect(analyzePlantImage).toHaveBeenCalledWith('data:image/jpeg;base64,AAAA', undefined, { farmerId: 'farmer-9', capturedFrom: 'video_call' });
    expect(hook.current.state.status).toBe('done');
  });

  it('says when the plan does not include photo checks, or they are used up', async () => {
    vi.mocked(analyzePlantImage)
      .mockRejectedValueOnce({ response: { status: 403, data: { upgradeRequired: true, limitReached: true } } })
      .mockRejectedValueOnce({ response: { status: 403, data: { limitReached: true, error: 'You have reached your ai_vision limit of 50 for the current period.' } } });
    const { result: hook } = renderHook(() => useFrameCheck());
    await act(() => hook.current.check('data:image/jpeg;base64,AAAA'));
    const { rerender } = render(<FrameCheckPanel state={hook.current.state} onClose={vi.fn()} />);
    expect(screen.getByRole('alert')).toHaveTextContent('Your plan does not include photo checks');
    await act(() => hook.current.check('data:image/jpeg;base64,AAAA'));
    rerender(<FrameCheckPanel state={hook.current.state} onClose={vi.fn()} />);
    expect(screen.getByRole('alert')).toHaveTextContent('limit of 50');
  });

  it('shows the result the way Disease diagnosis does', () => {
    useAppStore.setState({ user: { id: 'o1', email: 'o@example.org', role: 'extension_officer' } as never });
    render(<FrameCheckPanel state={{ status: 'done', frame: 'data:image/jpeg;base64,AAAA', result }} onClose={vi.fn()} />);
    expect(screen.getByRole('heading', { name: 'Possible leaf rust' })).toBeInTheDocument();
    expect(screen.getByText('Crop in the photo: maize')).toBeInTheDocument();
  });
});

describe('the person on camera', () => {
  it('is told who took a picture of their video, and the notice closes itself', () => {
    vi.useFakeTimers();
    const onClose = vi.fn();
    render(<FrameCapturedNotice notice={{ userName: 'Daniel Banda', at: '2026-11-29T05:00:00Z' }} onClose={onClose} />);
    expect(screen.getByRole('status')).toHaveTextContent('Daniel Banda took a picture of your video to check the plant. The picture is kept with the result.');
    vi.advanceTimersByTime(15_000);
    expect(onClose).toHaveBeenCalled();
    vi.useRealTimers();
  });
});
