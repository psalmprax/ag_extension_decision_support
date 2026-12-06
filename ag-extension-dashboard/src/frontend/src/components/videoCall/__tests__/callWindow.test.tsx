import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { copyWithToast } from '@/lib/copyText';
import { callInviteLink, newCallRoomId } from '../callLinks';
import { InvitePanel } from '../InvitePanel';
import { PreCallView } from '../PreCallView';
import { CallControls } from '../CallControls';
import { CallError } from '../CallError';
import { VideoCall } from '../../VideoCall';

vi.mock('@/lib/copyText', () => ({ copyWithToast: vi.fn(() => Promise.resolve(true)) }));

const webrtc = vi.hoisted(() => ({
  state: {} as Record<string, unknown>,
}));
vi.mock('@/hooks/useWebRTC', () => ({ useWebRTC: () => webrtc.state }));

// jsdom has no media playback; a preview only needs play() to resolve here.
HTMLMediaElement.prototype.play = () => Promise.resolve();

const track = () => ({ stop: vi.fn() });
const fakeStream = () => {
  const tracks = [track(), track()];
  return { getTracks: () => tracks, tracks } as unknown as MediaStream & { tracks: ReturnType<typeof track>[] };
};

function mockGetUserMedia(impl: () => Promise<MediaStream>) {
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: vi.fn(impl) } });
}

afterEach(() => {
  vi.clearAllMocks();
  Reflect.deleteProperty(navigator, 'mediaDevices');
  Reflect.deleteProperty(navigator, 'share');
});

describe('call links', () => {
  it('are unguessable: a new random room each time, in the server’s room format', () => {
    const first = newCallRoomId();
    const second = newCallRoomId();
    expect(first).toMatch(/^tele-[0-9a-f]{32}$/);
    expect(first).not.toBe(second);
    // The server accepts [a-zA-Z0-9_-]{3,64} and keeps non-UUID rooms in memory, as before.
    expect(first).toMatch(/^[a-zA-Z0-9_-]{3,64}$/);
  });

  it('point at the farmer join page', () => {
    expect(callInviteLink('tele-abc')).toBe(`${window.location.origin}/tele-call/tele-abc`);
  });
});

describe('the invite panel', () => {
  it('shows the whole link and copies it', () => {
    render(<InvitePanel roomId="tele-abc" />);
    expect(screen.getByLabelText('Invite link')).toHaveValue(`${window.location.origin}/tele-call/tele-abc`);
    fireEvent.click(screen.getByRole('button', { name: 'Copy link' }));
    expect(copyWithToast).toHaveBeenCalledWith(`${window.location.origin}/tele-call/tele-abc`, expect.stringMatching(/Invite link copied/));
  });

  it('offers the phone’s share sheet only where the browser has one', async () => {
    const { unmount } = render(<InvitePanel roomId="tele-abc" />);
    expect(screen.queryByRole('button', { name: 'Share' })).toBeNull();
    unmount();

    const share = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, 'share', { configurable: true, value: share });
    render(<InvitePanel roomId="tele-abc" />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Share' })); });
    expect(share).toHaveBeenCalledWith(expect.objectContaining({ url: `${window.location.origin}/tele-call/tele-abc` }));
  });
});

describe('the camera check before a call', () => {
  it('previews the real camera, then lets go of it when the call starts', async () => {
    const stream = fakeStream();
    mockGetUserMedia(() => Promise.resolve(stream));
    const onStart = vi.fn();
    render(<PreCallView isHost isJoining={false} onStart={onStart} />);

    expect(screen.getByText('Your camera is off')).toBeInTheDocument();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Check camera and mic' })); });
    expect(screen.getByText('Camera and mic are on', { selector: 'span' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Start call' }));
    expect(stream.tracks.every(t => t.stop.mock.calls.length > 0)).toBe(true);
    expect(onStart).toHaveBeenCalled();
  });

  it('says how to fix a blocked camera, and offers to try again', async () => {
    mockGetUserMedia(() => Promise.reject(new DOMException('Permission denied', 'NotAllowedError')));
    render(<PreCallView isHost isJoining={false} onStart={vi.fn()} />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Check camera and mic' })); });
    expect(screen.getByRole('alert')).toHaveTextContent(/blocked the camera or microphone/);
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });

  it('explains a browser that cannot use a camera here', async () => {
    render(<PreCallView isHost isJoining={false} onStart={vi.fn()} />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Check camera and mic' })); });
    expect(screen.getByRole('alert')).toHaveTextContent(/secure \(https\) page/);
  });

  it('asks a farmer to join rather than start, and shows the invite only to the host', () => {
    const { rerender } = render(<PreCallView isHost={false} isJoining={false} onStart={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Join call' })).toBeInTheDocument();
    rerender(<PreCallView isHost isJoining onStart={vi.fn()} invite={<p>invite panel</p>} />);
    expect(screen.getByRole('button', { name: /Starting/ })).toBeDisabled();
    expect(screen.getByText('invite panel')).toBeInTheDocument();
  });
});

describe('the call controls', () => {
  const props = { inCallCount: 2, micOn: true, cameraOn: true, isRecording: false, onToggleMic: vi.fn(), onToggleCamera: vi.fn(), onToggleRecording: vi.fn(), onFinish: vi.fn() };

  it('name every control, and say honestly that recording is of your own camera', () => {
    render(<CallControls {...props} isHost />);
    expect(screen.getByText('2 in call')).toBeInTheDocument();
    // Named by what pressing does; no pressed state on top, which would read "Unmute, pressed".
    expect(screen.getByRole('button', { name: 'Mute' })).not.toHaveAttribute('aria-pressed');
    expect(screen.getByRole('button', { name: 'Turn camera off' })).toBeInTheDocument();
    // Honest: the recording has your camera and your microphone, not the farmer.
    expect(screen.getByRole('button', { name: 'Record your camera and mic' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'End call for everyone' }));
    expect(props.onFinish).toHaveBeenCalled();
  });

  it('let a farmer leave, never end the call for everyone', () => {
    render(<CallControls {...props} isHost={false} micOn={false} />);
    expect(screen.getByRole('button', { name: 'Unmute' })).not.toHaveAttribute('aria-pressed');
    expect(screen.getByRole('button', { name: 'Leave call' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'End call for everyone' })).toBeNull();
  });
});

describe('a call that cannot start', () => {
  it('turns a browser refusal into what to do', () => {
    const onRetry = vi.fn();
    render(<CallError error="Permission denied" onRetry={onRetry} />);
    expect(screen.getByRole('alert')).toHaveTextContent(/Allow them for this site/);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(onRetry).toHaveBeenCalled();
  });
});

describe('the call itself', () => {
  const inCall = (over: Record<string, unknown> = {}) => {
    webrtc.state = {
      localStream: fakeStream(), remoteStreams: new Map(), isInCall: true, isAudioEnabled: true, isVideoEnabled: true,
      participants: [], startCall: vi.fn(), joinCall: vi.fn(), leaveCall: vi.fn(), toggleAudio: vi.fn(), toggleVideo: vi.fn(),
      endCall: vi.fn(), error: null, isRecording: false, recordedUrl: null, startRecording: vi.fn(), stopRecording: vi.fn(),
      frameNotice: null, clearFrameNotice: vi.fn(), announceFrameCapture: vi.fn(), remoteCameraOff: new Set(), ...over,
    };
  };

  it('names the farmer on their tile, from what they gave when joining', () => {
    inCall({
      remoteStreams: new Map([['farmer-1', fakeStream()]]),
      participants: [{ id: 'farmer-1', socketId: '', name: 'Alinafe Kachale' }],
    });
    render(<VideoCall roomId="tele-abc" userId="officer-1" userName="Daniel Banda" isHost invite={<p>invite panel</p>} />);
    expect(screen.getByText('Alinafe Kachale')).toBeInTheDocument();
    expect(screen.getByText('2 in call')).toBeInTheDocument();
    // Once someone has joined, the invite gives way to the call.
    expect(screen.queryByText('invite panel')).toBeNull();
  });

  it('keeps the invite at hand while the host waits, and shows a recording badge while recording', () => {
    inCall({ isRecording: true });
    render(<VideoCall roomId="tele-abc" userId="officer-1" userName="Daniel Banda" isHost invite={<p>invite panel</p>} />);
    expect(screen.getByText('Waiting for the farmer to join')).toBeInTheDocument();
    expect(screen.getByText('invite panel')).toBeInTheDocument();
    expect(screen.getByText('Recording your camera and mic')).toBeInTheDocument();
  });

  it('tells a farmer who they are waiting for, and lets them leave without ending the call', () => {
    inCall();
    const onEnd = vi.fn();
    render(<VideoCall roomId="tele-abc" userId="farmer-1" userName="Grace Wanjiku" onEnd={onEnd} />);
    expect(screen.getByText('Waiting for your extension officer')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Leave call' }));
    expect(webrtc.state.leaveCall).toHaveBeenCalled();
    expect(webrtc.state.endCall).not.toHaveBeenCalled();
    expect(onEnd).toHaveBeenCalled();
  });
});
