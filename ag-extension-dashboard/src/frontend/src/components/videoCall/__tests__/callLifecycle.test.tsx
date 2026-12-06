import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { PreCallView } from '../PreCallView';
import { RemoteVideo } from '../RemoteVideo';
import { CallError } from '../CallError';
import { useCameraCheck } from '../useCameraCheck';
import { useCallRooms } from '../useCallRooms';
import { useCallRoomStore } from '../callRoomStore';
import { useAppStore, type User } from '@/store/useAppStore';
import { VideoCall } from '../../VideoCall';

const webrtc = vi.hoisted(() => ({ state: {} as Record<string, unknown>, options: {} as { endOnUnmount?: boolean } }));
vi.mock('@/hooks/useWebRTC', () => ({
  useWebRTC: (options: { endOnUnmount?: boolean } = {}) => {
    webrtc.options = options;
    return webrtc.state;
  },
}));

// jsdom has no media playback; a video only needs play() to resolve here.
HTMLMediaElement.prototype.play = () => Promise.resolve();

const track = () => ({ stop: vi.fn() });
const fakeStream = () => {
  const tracks = [track(), track()];
  return { getTracks: () => tracks, tracks } as unknown as MediaStream & { tracks: ReturnType<typeof track>[] };
};
const allStopped = (stream: { tracks: ReturnType<typeof track>[] }) => stream.tracks.every(t => t.stop.mock.calls.length > 0);

/** A camera request answered later, as a person answers the browser's prompt. */
function pendingCamera() {
  const answer: { grant: (stream: MediaStream) => void } = { grant: () => undefined };
  const getUserMedia = vi.fn(() => new Promise<MediaStream>(resolve => { answer.grant = resolve; }));
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia } });
  return answer;
}

afterEach(() => {
  vi.restoreAllMocks();
  Reflect.deleteProperty(navigator, 'mediaDevices');
  useCallRoomStore.setState({ rooms: {} });
  useAppStore.setState({ user: null });
});

const officer = (id: string): User => ({ id, firstName: 'Daniel', lastName: 'Banda', email: `${id}@example.com`, role: 'extension_officer' });

describe('a camera the browser grants late', () => {
  it('is released at once when the window closed while the browser was asking', async () => {
    const camera = pendingCamera();
    const { result, unmount } = renderHook(() => useCameraCheck());
    let pending: Promise<void> = Promise.resolve();
    act(() => { pending = result.current.start(); });

    unmount();
    const stream = fakeStream();
    await act(async () => { camera.grant(stream); await pending; });

    expect(allStopped(stream)).toBe(true);
  });

  it('is released when the check was stopped first, and the check stays off', async () => {
    const camera = pendingCamera();
    const { result } = renderHook(() => useCameraCheck());
    let pending: Promise<void> = Promise.resolve();
    act(() => { pending = result.current.start(); });
    expect(result.current.status).toBe('asking');

    act(() => result.current.stop());
    const stream = fakeStream();
    await act(async () => { camera.grant(stream); await pending; });

    expect(allStopped(stream)).toBe(true);
    expect(result.current.status).toBe('off');
    expect(result.current.stream).toBeNull();
  });
});

describe('keyboard focus in the camera check', () => {
  it('moves to Start once the camera is on, instead of falling out of the window', async () => {
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: () => Promise.resolve(fakeStream()) } });
    render(<PreCallView isHost isJoining={false} onStart={vi.fn()} />);
    const check = screen.getByRole('button', { name: 'Check camera and mic' });
    check.focus();
    await act(async () => { fireEvent.click(check); });
    expect(screen.getByRole('button', { name: 'Start call' })).toHaveFocus();
  });
});

describe('what a screen reader hears in the camera check', () => {
  it('announces the request and then the camera coming on, from a status line that is always there', async () => {
    const camera = pendingCamera();
    render(<PreCallView isHost isJoining={false} onStart={vi.fn()} />);
    const status = screen.getByRole('status');
    expect(status).toHaveTextContent('');

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Check camera and mic' })); });
    expect(status).toHaveTextContent('Allow the camera and microphone in your browser');

    await act(async () => { camera.grant(fakeStream()); await Promise.resolve(); });
    expect(screen.getByRole('status')).toBe(status);
    expect(status).toHaveTextContent('Camera and mic are on');
  });
});

describe('a call that has ended', () => {
  it('tells a farmer whose old link is opened that it has ended, with no retry that could never work', () => {
    render(<CallError error="This call has ended. If your officer calls again, they will send you a new link." onRetry={vi.fn()} />);
    expect(screen.getByRole('status')).toHaveTextContent('The call has ended');
    expect(screen.getByRole('status')).toHaveTextContent('If they call again, they will send you a new link.');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('offers an officer Close, which gives up the old link, instead of a retry that can never work', () => {
    const onEnd = vi.fn();
    webrtc.state = { ...webrtc.state, error: 'Call has ended', isInCall: false, startCall: vi.fn(), joinCall: vi.fn(), leaveCall: vi.fn() };
    render(<VideoCall roomId="tele-abc" userId="officer-1" userName="Daniel Banda" isHost onEnd={onEnd} />);

    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onEnd).toHaveBeenCalledTimes(1);
  });

  it('keeps Try again for an officer whose call failed for any other reason', () => {
    render(<CallError error="The call server did not answer." onRetry={vi.fn()} onClose={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Close' })).toBeNull();
  });
});

describe('a camera another app is holding', () => {
  it('says so in the check, rather than blaming the browser', async () => {
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: () => Promise.reject(new DOMException('Could not start video source', 'NotReadableError')) },
    });
    render(<PreCallView isHost isJoining={false} onStart={vi.fn()} />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Check camera and mic' })); });
    expect(screen.getByRole('alert')).toHaveTextContent(/Another app is using your camera or microphone/);
  });

  it('says so when the call itself cannot open it', () => {
    render(<CallError error="Could not start video source" onRetry={vi.fn()} />);
    expect(screen.getByRole('alert')).toHaveTextContent(/Another app is using your camera or microphone/);
  });
});

describe('starting a call', () => {
  it('shows the call’s own camera while the server answers, not "Your camera is off"', () => {
    render(<PreCallView isHost isJoining onStart={vi.fn()} liveStream={fakeStream()} />);
    expect(screen.getByText('Camera and mic are on', { selector: 'span' })).toBeInTheDocument();
    expect(screen.queryByText('Your camera is off')).toBeNull();
    expect(screen.getByRole('button', { name: /Starting/ })).toBeDisabled();
  });

  it('stays on "Starting…" until the call is live, so Start cannot open a second camera', async () => {
    webrtc.state = {
      isInCall: false, error: null, localStream: null, remoteStreams: new Map(), participants: [],
      startCall: vi.fn(() => Promise.resolve()), joinCall: vi.fn(), leaveCall: vi.fn(), endCall: vi.fn(), remoteCameraOff: new Set(),
    };
    render(<VideoCall roomId="tele-abc" userId="officer-1" userName="Daniel Banda" isHost />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Start call' })); });

    expect(webrtc.state.startCall).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: /Starting/ })).toBeDisabled();
  });
});

describe('when a call stops', () => {
  const callState = (isInCall: boolean) => ({
    isInCall, error: null, localStream: null, remoteStreams: new Map(), participants: [], isAudioEnabled: true, isVideoEnabled: true,
    isRecording: false, recordedUrl: null, frameNotice: null, startCall: vi.fn(() => Promise.resolve()), joinCall: vi.fn(() => Promise.resolve()),
    leaveCall: vi.fn(), endCall: vi.fn(), toggleAudio: vi.fn(), toggleVideo: vi.fn(), startRecording: vi.fn(), stopRecording: vi.fn(),
    clearFrameNotice: vi.fn(), announceFrameCapture: vi.fn(), remoteCameraOff: new Set<string>(),
  });

  it('tells a farmer their officer ended it, instead of leaving them on "Joining…"', async () => {
    webrtc.state = callState(false);
    const { rerender } = render(<VideoCall roomId="tele-abc" userId="farmer-1" userName="Grace Wanjiku" />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Join call' })); });
    webrtc.state = callState(true);
    rerender(<VideoCall roomId="tele-abc" userId="farmer-1" userName="Grace Wanjiku" />);

    // The officer presses "End call for everyone": the farmer's side is told and leaves.
    webrtc.state = callState(false);
    rerender(<VideoCall roomId="tele-abc" userId="farmer-1" userName="Grace Wanjiku" />);

    expect(screen.getByRole('status')).toHaveTextContent('The call has ended');
    expect(screen.queryByRole('button', { name: /Joining/ })).toBeNull();
  });

  it('offers Join again to a farmer who left by themselves', async () => {
    webrtc.state = callState(false);
    const { rerender } = render(<VideoCall roomId="tele-abc" userId="farmer-1" userName="Grace Wanjiku" />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Join call' })); });
    webrtc.state = callState(true);
    rerender(<VideoCall roomId="tele-abc" userId="farmer-1" userName="Grace Wanjiku" />);

    fireEvent.click(screen.getByRole('button', { name: 'Leave call' }));
    webrtc.state = callState(false);
    rerender(<VideoCall roomId="tele-abc" userId="farmer-1" userName="Grace Wanjiku" />);

    expect(screen.getByRole('button', { name: 'Join call' })).toBeEnabled();
    expect(screen.queryByText('The call has ended')).toBeNull();
  });

  it('asks the call itself to end for everyone when an AI-panel call’s window closes, and only leaves a farmer’s call', () => {
    // useWebRTC sends "end call" before its own socket closes (tested in useWebRTC.test.ts); the
    // view only tells it to, and always releases the call locally.
    webrtc.state = callState(true);
    const panelCall = render(<VideoCall roomId="tele-abc" userId="officer-1" userName="Daniel Banda" isHost endOnUnmount />);
    expect(webrtc.options.endOnUnmount).toBe(true);
    panelCall.unmount();
    expect(webrtc.state.leaveCall).toHaveBeenCalledTimes(1);

    webrtc.state = callState(true);
    const farmerCall = render(<VideoCall roomId="tele-def" userId="officer-1" userName="Daniel Banda" isHost />);
    expect(webrtc.options.endOnUnmount).toBe(false);
    farmerCall.unmount();
    expect(webrtc.state.leaveCall).toHaveBeenCalledTimes(1);

    // A farmer never ends the call for everyone, whatever the window asks.
    webrtc.state = callState(true);
    render(<VideoCall roomId="tele-ghi" userId="farmer-1" userName="Grace Wanjiku" endOnUnmount />);
    expect(webrtc.options.endOnUnmount).toBe(false);
  });

  it('shows a dot that is not green on a tile whose person turned their camera off', () => {
    webrtc.state = { ...callState(true), remoteStreams: new Map([['farmer-1', fakeStream()]]), remoteCameraOff: new Set(['farmer-1']) };
    render(<VideoCall roomId="tele-abc" userId="officer-1" userName="Daniel Banda" isHost />);
    const remoteDot = screen.getByText('Participant').previousElementSibling;
    expect(remoteDot).toHaveClass('bg-slate-400');
    expect(remoteDot).not.toHaveClass('bg-emerald-400');
  });

  it('announces a finished recording through a status line that was already there, with Download outside it', () => {
    webrtc.state = callState(true);
    const { rerender } = render(<VideoCall roomId="tele-abc" userId="officer-1" userName="Daniel Banda" isHost />);
    const before = screen.getAllByRole('status').find(el => el.textContent === '');
    expect(before).toBeDefined();

    webrtc.state = { ...callState(true), recordedUrl: 'blob:recording' };
    rerender(<VideoCall roomId="tele-abc" userId="officer-1" userName="Daniel Banda" isHost />);
    const status = screen.getAllByRole('status').find(el => el.textContent === 'Your camera and mic recording is ready');
    expect(status).toBe(before);
    expect(status?.querySelector('a')).toBeNull();
    expect(screen.getByRole('link', { name: 'Download' })).toHaveAttribute('href', 'blob:recording');
  });

  it('offers Start again to an officer whose call was ended from elsewhere', async () => {
    webrtc.state = callState(false);
    const { rerender } = render(<VideoCall roomId="tele-abc" userId="officer-1" userName="Daniel Banda" isHost />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Start call' })); });
    webrtc.state = callState(true);
    rerender(<VideoCall roomId="tele-abc" userId="officer-1" userName="Daniel Banda" isHost />);
    webrtc.state = callState(false);
    rerender(<VideoCall roomId="tele-abc" userId="officer-1" userName="Daniel Banda" isHost />);

    expect(screen.getByRole('button', { name: 'Start call' })).toBeEnabled();
  });
});

describe('the other person’s sound', () => {
  it('offers a tap when the phone blocks a video with sound, and plays on that tap', async () => {
    const play = vi.spyOn(HTMLMediaElement.prototype, 'play')
      .mockRejectedValueOnce(new DOMException('play() needs a user gesture', 'NotAllowedError'))
      .mockResolvedValue(undefined);
    render(<RemoteVideo stream={fakeStream()} name="Alinafe Kachale" />);

    fireEvent.click(await screen.findByRole('button', { name: 'Tap to hear the call' }));

    await waitFor(() => expect(screen.queryByRole('button', { name: 'Tap to hear the call' })).toBeNull());
    expect(play).toHaveBeenCalledTimes(2);
  });
});

describe('call rooms', () => {
  it('keep a farmer’s room when the window is closed and reopened, so the link they have still works', () => {
    const { result } = renderHook(() => useCallRooms());
    act(() => result.current.open('farmer-1'));
    const first = result.current.roomId;
    expect(first).toMatch(/^tele-[0-9a-f]{32}$/);

    act(() => result.current.close());
    expect(result.current.roomId).toBeNull();
    act(() => result.current.open('farmer-1'));
    expect(result.current.roomId).toBe(first);

    act(() => result.current.open('farmer-2'));
    expect(result.current.roomId).not.toBe(first);
  });

  it('outlive the screen that opened them: closing the farmer’s panel keeps the link they were sent', () => {
    useAppStore.setState({ user: officer('officer-1') });
    const first = renderHook(() => useCallRooms());
    act(() => first.result.current.open('farmer-1'));
    const room = first.result.current.roomId;
    first.unmount();

    // The farmer opened again, from the activity stream or their record: the same room.
    const again = renderHook(() => useCallRooms());
    act(() => again.result.current.open('farmer-1'));
    expect(again.result.current.roomId).toBe(room);
    // Kept for the browser tab, so a reload keeps it too.
    expect(sessionStorage.getItem('ag-call-rooms')).toContain(room as string);
  });

  it('are never shared with another officer signed in on the same tab', () => {
    useAppStore.setState({ user: officer('officer-1') });
    const first = renderHook(() => useCallRooms());
    act(() => first.result.current.open('farmer-1'));
    const room = first.result.current.roomId;

    act(() => useAppStore.setState({ user: officer('officer-2') }));
    const second = renderHook(() => useCallRooms());
    act(() => second.result.current.open('farmer-1'));
    expect(second.result.current.roomId).not.toBe(room);
  });

  it('retire the room when the call is ended for everyone, so the next call gets a new link', () => {
    const { result } = renderHook(() => useCallRooms());
    act(() => result.current.open('farmer-1'));
    const first = result.current.roomId;

    act(() => result.current.end('farmer-1'));
    expect(result.current.roomId).toBeNull();
    act(() => result.current.open('farmer-1'));
    expect(result.current.roomId).not.toBe(first);
  });

  it('give a new link on every new call that is not one farmer’s, even after a reload left the old one', () => {
    useAppStore.setState({ user: officer('officer-1') });
    const before = renderHook(() => useCallRooms());
    act(() => before.result.current.openNew('ai-panel'));
    const first = before.result.current.roomId;
    before.unmount();

    // A reload: the old room is still kept for the tab, but a new call never reuses it.
    const after = renderHook(() => useCallRooms());
    act(() => after.result.current.openNew('ai-panel'));
    expect(after.result.current.roomId).toMatch(/^tele-[0-9a-f]{32}$/);
    expect(after.result.current.roomId).not.toBe(first);
    expect(sessionStorage.getItem('ag-call-rooms')).not.toContain(first as string);
  });
});
