import React, { useEffect, useState } from 'react';
import { useLanguage } from '../lib/LanguageContext';
import { useWebRTC } from '../hooks/useWebRTC';
import { useAppStore } from '../store/useAppStore';
import { RemoteVideo } from './videoCall/RemoteVideo';
import { useFrameCheck } from './videoCall/useFrameCheck';
import { FrameCheckNote, FrameCheckPanel } from './videoCall/FrameCheckPanel';
import { FrameCapturedNotice } from './videoCall/FrameCapturedNotice';
import { WaitingForPeer } from './videoCall/WaitingForPeer';
import { PreCallView } from './videoCall/PreCallView';
import { LocalVideo } from './videoCall/LocalVideo';
import { CallControls } from './videoCall/CallControls';
import { RecordingBar } from './videoCall/RecordingBar';
import { CallError } from './videoCall/CallError';
import { CallEnded } from './videoCall/CallEnded';

interface VideoCallProps {
  roomId: string;
  userId: string;
  userName: string;
  isHost?: boolean;
  onEnd?: () => void;
  /** The farmer this call is with, when known: frame checks are recorded against them. */
  farmerId?: string;
  /** For the host: the invite panel, shown beside the camera before the call. */
  invite?: React.ReactNode;
  /** Told when the call goes live and when it stops, so the window can guard a live call. */
  onInCallChange?: (inCall: boolean) => void;
  /** For the host: closing ends the call for everyone rather than only leaving it. */
  endOnUnmount?: boolean;
}

/** A video call: the camera check and start or join, then the call itself. */
export function VideoCall({ roomId, userId, userName, isHost = false, onEnd, farmerId, invite, onInCallChange, endOnUnmount = false }: VideoCallProps) {
  const call = useWebRTC();
  const { t } = useLanguage();
  // Officers and administrators may check crops; farmers are the ones showing them.
  const canCheck = ['extension_officer', 'admin'].includes(useAppStore(s => s.user?.role) ?? '');
  const frameCheck = useFrameCheck(farmerId);
  const [isJoining, setIsJoining] = useState(false);
  const { leaveCall, endCall, isInCall } = call;
  // Starting lasts until the server answers: the call's camera is already on by then.
  const starting = isJoining && !isInCall && !call.error;
  // When the call stops, Start or Join is offered again; a farmer whose officer ended it is told so.
  const [wasInCall, setWasInCall] = useState(isInCall);
  const [leftByMe, setLeftByMe] = useState(false);
  const [endedByOfficer, setEndedByOfficer] = useState(false);
  if (wasInCall !== isInCall) {
    setWasInCall(isInCall);
    if (!isInCall) {
      setIsJoining(false);
      if (!isHost && !leftByMe) setEndedByOfficer(true);
    }
  }

  const begin = () => {
    setLeftByMe(false);
    setEndedByOfficer(false);
    setIsJoining(true);
    void (isHost ? call.startCall(roomId, userId, userName) : call.joinCall(roomId, userId, userName));
  };

  const finish = () => {
    setLeftByMe(true);
    setIsJoining(false);
    if (isHost) call.endCall();
    else call.leaveCall();
    onEnd?.();
  };

  // Unmount teardown: dismissing the window without pressing End must still release the
  // camera/microphone and close the peer connections and signalling socket.
  const endsOnUnmount = isHost && endOnUnmount;
  useEffect(() => () => { if (endsOnUnmount) endCall(); else leaveCall(); }, [endsOnUnmount, endCall, leaveCall]);

  useEffect(() => { onInCallChange?.(isInCall); }, [isInCall, onInCallChange]);

  if (call.error) return <CallError error={call.error} onRetry={begin} />;

  if (endedByOfficer) return <CallEnded />;

  if (!isInCall) {
    return <PreCallView isHost={isHost} isJoining={starting} onStart={begin} liveStream={call.localStream} invite={isHost ? invite : undefined} />;
  }

  const nameOf = (peerId: string) =>
    call.participants.find(p => p.id === peerId)?.name || t('call_participant', { defaultValue: 'Participant' });

  return (
    <div>
      <div className="bg-slate-950">
        <FrameCapturedNotice notice={call.frameNotice} onClose={call.clearFrameNotice} />
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 p-3 sm:p-4">
          <LocalVideo stream={call.localStream} cameraOn={call.isVideoEnabled} userName={userName} isRecording={call.isRecording} />
          {Array.from(call.remoteStreams.entries()).map(([peerId, stream]) => (
            <RemoteVideo
              key={peerId}
              stream={stream}
              name={nameOf(peerId)}
              onCheckFrame={canCheck ? frame => {
                call.announceFrameCapture();
                void frameCheck.check(frame);
              } : undefined}
              checking={frameCheck.state.status === 'checking'}
            />
          ))}
          {call.remoteStreams.size === 0 && <WaitingForPeer isHost={isHost} />}
        </div>
        <CallControls
          isHost={isHost}
          inCallCount={call.remoteStreams.size + 1}
          micOn={call.isAudioEnabled}
          cameraOn={call.isVideoEnabled}
          isRecording={call.isRecording}
          onToggleMic={call.toggleAudio}
          onToggleCamera={call.toggleVideo}
          onToggleRecording={call.isRecording ? call.stopRecording : call.startRecording}
          onFinish={finish}
        />
        {canCheck && call.remoteStreams.size > 0 && <FrameCheckNote />}
        <FrameCheckPanel state={frameCheck.state} onClose={frameCheck.close} />
        {call.recordedUrl && <RecordingBar recordedUrl={call.recordedUrl} roomId={roomId} />}
      </div>
      {/* Until someone joins, the host keeps the link to send at hand. */}
      {isHost && invite && call.remoteStreams.size === 0 && <div className="p-3 sm:p-4">{invite}</div>}
    </div>
  );
}

export default VideoCall;
