import { useState, useRef, useCallback, useEffect } from 'react';
import { io, Socket } from 'socket.io-client';

export interface Participant {
  id: string;
  socketId: string;
  name: string;
}

interface UseWebRTCReturn {
  localStream: MediaStream | null;
  remoteStreams: Map<string, MediaStream>;
  isInCall: boolean;
  isAudioEnabled: boolean;
  isVideoEnabled: boolean;
  participants: Participant[];
  startCall: (roomId: string, userId: string, userName: string) => Promise<void>;
  joinCall: (roomId: string, userId: string, userName: string) => Promise<void>;
  leaveCall: () => void;
  toggleAudio: () => void;
  toggleVideo: () => void;
  endCall: () => void;
  error: string | null;
  isRecording: boolean;
  recordedUrl: string | null;
  startRecording: () => void;
  stopRecording: () => void;
  /** Someone else in the call took a still of this camera to check a plant. */
  frameNotice: { userName: string; at: string } | null;
  clearFrameNotice: () => void;
  /** Tells the others in the call that a still of their video is being checked. */
  announceFrameCapture: () => void;
  /** People in the call whose camera is turned off, by their id. */
  remoteCameraOff: ReadonlySet<string>;
}

interface UseWebRTCOptions {
  /**
   * For a host whose window is not tied to one farmer: leaving the screen ends the call for
   * everyone. The hook sends that before its own socket closes, so it always reaches the server.
   */
  endOnUnmount?: boolean;
}

type PeerConnections = Map<string, RTCPeerConnection>;

interface RtcSample {
  inboundBytes: number;
  rtt: number | null;
}

/** Pull the inbound byte count and round-trip time from a getStats report. */
function extractInboundSample(stats: RTCStatsReport): RtcSample {
  let inboundBytes = 0;
  let rtt: number | null = null;
  (stats as unknown as Map<string, unknown>).forEach((value: unknown) => {
    const rec = value as Record<string, unknown>;
    if (rec.type === 'inbound-rtp' && typeof rec.bytesReceived === 'number') inboundBytes = rec.bytesReceived as number;
    if (rec.type === 'candidate-pair' && rec.state === 'succeeded' && typeof rec.currentRoundTripTime === 'number') rtt = rec.currentRoundTripTime as number;
  });
  return { inboundBytes, rtt };
}

/** Adaptive bitrate: lower video senders to 300kbps on high RTT, restore to 800kbps on low RTT. */
function applyBitrateTargets(connections: PeerConnections, rtt: number): void {
  const target = rtt > 0.3 ? 300000 : rtt < 0.15 ? 800000 : null;
  if (target === null) return;
  for (const pc of connections.values()) {
    pc.getSenders().forEach(sender => applySenderBitrate(sender, target));
  }
}

function applySenderBitrate(sender: RTCRtpSender, target: number): void {
  if (sender.track?.kind !== 'video') return;
  try {
    const params = sender.getParameters();
    if (!params.encodings) params.encodings = [{}];
    if (params.encodings[0].maxBitrate !== target) {
      params.encodings[0].maxBitrate = target;
      void sender.setParameters(params);
    }
  } catch { /* sender parameter negotiation unsupported on this browser */ }
}

/** How long a start or join waits for the call server before giving up. */
export const SERVER_ANSWER_TIMEOUT_MS = 15_000;
const NO_ANSWER = 'The call server did not answer. Check your connection, then try again.';
/** The call server's answer for a room whose call was ended for everyone. */
const CALL_ENDED = 'Call has ended';
/** What a farmer is told when the call server refuses to let them into a call. */
function joinRefusal(error: string | undefined): string {
  if (error === 'Room not found or inactive') {
    return 'This call is not active yet. Ask your extension officer to start the call, then tap Join again.';
  }
  if (error === CALL_ENDED) return 'This call has ended. If your officer calls again, they will send you a new link.';
  return error || 'Could not join the call. Please try again.';
}

/** How long ending a call waits for the call server's answer before disconnecting anyway. */
export const END_CALL_ANSWER_TIMEOUT_MS = 2_000;

/**
 * Ask the call server to end the call for everyone, and run `afterwards` (which disconnects) only
 * once it answers, or after END_CALL_ANSWER_TIMEOUT_MS. socket.io ignores a message whose socket
 * has disconnected by the time its handler runs, so disconnecting straight after sending lost it.
 */
function endForEveryone(socket: Socket, roomId: string, userId: string, afterwards: () => void) {
  socket.timeout(END_CALL_ANSWER_TIMEOUT_MS).emit('end-call', { roomId, userId }, () => afterwards());
}

/** A set of people without one of them. */
function withoutPeer(set: ReadonlySet<string>, peerId: string): ReadonlySet<string> {
  if (!set.has(peerId)) return set;
  const next = new Set(set);
  next.delete(peerId);
  return next;
}

export function useWebRTC(options: UseWebRTCOptions = {}): UseWebRTCReturn {
  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  const [remoteStreams, setRemoteStreams] = useState<Map<string, MediaStream>>(new Map());
  const [remoteCameraOff, setRemoteCameraOff] = useState<ReadonlySet<string>>(new Set());
  const endOnUnmountRef = useRef(false);
  /** An end for everyone is waiting for the server's answer: its socket must stay open until then. */
  const endingRef = useRef(false);
  useEffect(() => { endOnUnmountRef.current = Boolean(options.endOnUnmount); }, [options.endOnUnmount]);
  const [isInCall, setIsInCall] = useState(false);
  const [isAudioEnabled, setIsAudioEnabled] = useState(true);
  const [isVideoEnabled, setIsVideoEnabled] = useState(true);
  const [participants, setParticipants] = useState<Participant[]>([]);
  const [error, setError] = useState<string | null>(null);
  /** Someone else in the call took a still of this camera to check a plant (who, and when). */
  const [frameNotice, setFrameNotice] = useState<{ userName: string; at: string } | null>(null);
  const [isRecording, setIsRecording] = useState(false);
  const [recordedUrl, setRecordedUrl] = useState<string | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const recordedChunksRef = useRef<Blob[]>([]);

  const socketRef = useRef<Socket | null>(null);
  const peerConnectionsRef = useRef<Map<string, RTCPeerConnection>>(new Map());
  const currentRoomRef = useRef<string | null>(null);
  const currentUserRef = useRef<{ id: string; name: string } | null>(null);
  /** How this call was entered, so it is entered the same way again after a reconnect. */
  const roomRequestRef = useRef<'create-room' | 'join-room'>('create-room');
  /**
   * The server has answered the start or join: the call is live. Only a live call rejoins after a
   * reconnect; a start or join still waiting is sent by socket.io itself once the connection opens.
   */
  const liveRef = useRef(false);
  const setLive = useCallback((live: boolean) => {
    liveRef.current = live;
    setIsInCall(live);
  }, []);

  /**
   * Mirror of `localStream` for the socket handlers.
   *
   * Those handlers are registered once on mount, so reading the `localStream` state
   * gave them the mount-time value (always null) and peers joining later received peer
   * connections with no local tracks. The ref always holds the current stream.
   */
  const localStreamRef = useRef<MediaStream | null>(null);
  const setStream = (stream: MediaStream | null) => {
    // A second start replaces the stream: release the old one, or its camera stays on.
    const previous = localStreamRef.current;
    if (previous && previous !== stream) previous.getTracks().forEach(track => track.stop());
    localStreamRef.current = stream;
    setLocalStream(stream);
  };

  // Each start or join is one attempt; leaving or starting again makes older answers stale.
  const attemptRef = useRef(0);

  /**
   * Ask the call server to start or join a room. An answer that never comes gives up after
   * SERVER_ANSWER_TIMEOUT_MS: the camera is released and the person is told, rather than
   * "Starting…" staying on screen for ever. socket.io's own timeout also drops the request if it
   * is still queued, so a retry never sends it twice; disconnecting takes us out of the room on
   * the server, so a late answer leaves no one behind.
   */
  const askServer = useCallback(<T,>(event: string, payload: Record<string, unknown>, onAnswer: (response: T) => void) => {
    const socket = socketRef.current;
    if (!socket) return;
    attemptRef.current += 1;
    const attempt = attemptRef.current;
    socket.timeout(SERVER_ANSWER_TIMEOUT_MS).emit(event, payload, (timedOut: Error | null, response: T) => {
      if (attempt !== attemptRef.current) return;
      if (timedOut) {
        // Give up completely: no camera, no half-made connections, no stale video tiles.
        peerConnectionsRef.current.forEach(pc => pc.close());
        peerConnectionsRef.current.clear();
        setRemoteStreams(new Map());
        setParticipants([]);
        setStream(null);
        setLive(false);
        socket.disconnect();
        setError(NO_ANSWER);
        return;
      }
      onAnswer(response);
    });
  }, [setLive]);

  const buildIceServers = () => {
    const turnUrl = import.meta.env.VITE_TURN_URL as string | undefined;
    const turnUser = import.meta.env.VITE_TURN_USERNAME as string | undefined;
    const turnCred = import.meta.env.VITE_TURN_CREDENTIAL as string | undefined;
    const allowPublicFallback = import.meta.env.VITE_ALLOW_PUBLIC_TURN === 'true';
    const servers: RTCIceServer[] = [
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: 'stun:stun1.l.google.com:19302' },
    ];
    if (turnUrl && turnUser && turnCred) {
      servers.push({ urls: turnUrl, username: turnUser, credential: turnCred });
    } else if (allowPublicFallback) {
      // Explicit opt-in only: public TURN for dev/preview NAT traversal
      servers.push({
        urls: 'turn:openrelay.metered.ca:80',
        username: 'openrelayproject',
        credential: 'openrelayproject',
      });
    }
    return { iceServers: servers };
  };
  const ICE_SERVERS = buildIceServers();

  const removePeer = (peerId: string) => {
    const pc = peerConnectionsRef.current.get(peerId);
    if (pc) {
      pc.close();
      peerConnectionsRef.current.delete(peerId);
    }
    setRemoteStreams(prev => {
      const newMap = new Map(prev);
      newMap.delete(peerId);
      return newMap;
    });
  };

  const handleRemoteOffer = async (
    socket: Socket,
    data: { offer: RTCSessionDescriptionInit; from: string }
  ) => {
    try {
      const pc = await createPeerConnection(data.from, false);
      await pc.setRemoteDescription(new RTCSessionDescription(data.offer));
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      socket.emit('answer', {
        roomId: currentRoomRef.current,
        answer,
        from: currentUserRef.current?.id,
        to: data.from,
      });
    } catch (e) {
      console.warn('Failed to handle offer:', e);
    }
  };

  const handleRemoteAnswer = async (data: { answer: RTCSessionDescriptionInit; from: string }) => {
    try {
      const pc = peerConnectionsRef.current.get(data.from);
      if (pc) {
        await pc.setRemoteDescription(new RTCSessionDescription(data.answer));
      }
    } catch (e) {
      console.warn('Failed to handle answer:', e);
    }
  };

  const handleRemoteIce = async (data: { candidate: RTCIceCandidateInit; from: string }) => {
    try {
      const pc = peerConnectionsRef.current.get(data.from);
      if (pc) {
        await pc.addIceCandidate(new RTCIceCandidate(data.candidate));
      }
    } catch (e) {
      console.warn('Failed to add ICE candidate:', e);
    }
  };

  useEffect(() => {
    let isMounted = true;

    const socket = io(window.location.origin, {
      path: '/socket.io',
      transports: ['websocket', 'polling'],
      autoConnect: false,
      reconnection: true,
      reconnectionAttempts: 3,
      reconnectionDelay: 2000,
      // Backend socket.io middleware verifies the httpOnly ag_token cookie on
      // the websocket upgrade — no token in the auth payload.
      auth: cb => cb({}),
    });

    socket.on('connect', () => {
      if (isMounted) {
        // Socket connected — ready for WebRTC signaling
      }
    });
    socket.on('connect_error', err => {
      if (isMounted) {
        console.warn('Socket connection error:', err.message);
      }
    });
    socket.on('user-joined', async (data: { userId: string; userName?: string }) => {
      // The host only hears of joiners here, so record who they are: their tile shows the name.
      setParticipants(prev => [
        ...prev.filter(p => p.id !== data.userId),
        { id: data.userId, socketId: '', name: data.userName?.trim() || '' },
      ]);
      // Camera changes are only sent when they happen, so someone joining is told ours is off.
      if (localStreamRef.current?.getVideoTracks()[0]?.enabled === false && currentRoomRef.current) {
        socket.emit('toggle-video', { roomId: currentRoomRef.current, userId: currentUserRef.current?.id, enabled: false });
      }
      await createPeerConnection(data.userId, true);
    });
    socket.on('user-left', (data: { userId: string }) => {
      setParticipants(prev => prev.filter(p => p.id !== data.userId));
      setRemoteCameraOff(prev => withoutPeer(prev, data.userId));
      removePeer(data.userId);
    });
    socket.on('video-toggled', (data: { userId: string; enabled: boolean }) => {
      setRemoteCameraOff(prev => (data.enabled ? withoutPeer(prev, data.userId) : new Set(prev).add(data.userId)));
    });
    socket.on('call-ended', () => leaveCall());
    // Signalling names the person it is for; in a call of three or four, a message for someone else
    // must not touch this side's connection to the sender.
    const forMe = (data: { to?: string }) => !data.to || data.to === currentUserRef.current?.id;
    socket.on('offer', (data: { offer: RTCSessionDescriptionInit; from: string; to?: string }) => {
      if (forMe(data)) void handleRemoteOffer(socket, data);
    });
    socket.on('answer', (data: { answer: RTCSessionDescriptionInit; from: string; to?: string }) => {
      if (forMe(data)) void handleRemoteAnswer(data);
    });
    socket.on('ice-candidate', (data: { candidate: RTCIceCandidateInit; from: string; to?: string }) => {
      if (forMe(data)) void handleRemoteIce(data);
    });
    socket.on('frame-captured', (data: { userName?: string; at?: string }) =>
      setFrameNotice({ userName: data?.userName ?? '', at: data?.at ?? new Date().toISOString() }));

    // When the connection drops, the server takes this socket out of the room and everyone else
    // closes their connection to it. Once it is back, rejoin the room as it was first entered: the
    // others are told and connect again, as they do for anyone joining.
    const rejoinAfterReconnect = () => {
      const roomId = currentRoomRef.current;
      const user = currentUserRef.current;
      if (!liveRef.current || !roomId || !user) return;
      peerConnectionsRef.current.forEach(pc => pc.close());
      peerConnectionsRef.current.clear();
      setRemoteStreams(new Map());
      setRemoteCameraOff(new Set());
      setParticipants([]);
      socket.emit('register', user.id);
      const request = roomRequestRef.current;
      askServer<{ success: boolean; participants?: Participant[]; error?: string }>(
        request,
        { roomId, userId: user.id, userName: user.name },
        response => {
          if (!response.success) {
            leaveCall();
            setError(request === 'join-room' ? joinRefusal(response.error) : response.error || NO_ANSWER);
            return;
          }
          setParticipants(response.participants || []);
          if (localStreamRef.current?.getVideoTracks()[0]?.enabled === false) {
            socket.emit('toggle-video', { roomId, userId: user.id, enabled: false });
          }
        }
      );
    };
    // Every reconnect attempt failed: the call cannot go on, so release it and say why.
    const giveUpAfterReconnecting = () => {
      if (!currentRoomRef.current) return;
      leaveCall();
      setError(NO_ANSWER);
    };
    socket.io.on('reconnect', rejoinAfterReconnect);
    socket.io.on('reconnect_failed', giveUpAfterReconnecting);

    socketRef.current = socket;
    const peerConnections = peerConnectionsRef.current;

    return () => {
      isMounted = false;
      socket.io.off('reconnect', rejoinAfterReconnect);
      socket.io.off('reconnect_failed', giveUpAfterReconnecting);

      // A host whose closing ends the call tells everyone, and this socket closes only once the
      // server has answered. The room is cleared first, so the screen's own leaveCall on unmount
      // (which runs after this) cannot close the socket sooner.
      const endingRoom = endOnUnmountRef.current ? currentRoomRef.current : null;
      const endingUser = currentUserRef.current;
      if (endingRoom && endingUser) {
        currentRoomRef.current = null;
        endingRef.current = true;
        endForEveryone(socket, endingRoom, endingUser.id, () => socket.close());
      }

      // Unmount teardown: closing the call UI (rather than pressing End) must release
      // the camera/microphone and every peer connection. Without this the capture
      // device stayed active and recording in the background.
      const stream = localStreamRef.current;
      if (stream) {
        stream.getTracks().forEach(track => track.stop());
        localStreamRef.current = null;
        setLocalStream(null);
      }
      peerConnections.forEach(pc => pc.close());
      peerConnections.clear();

      // Only close if socket is fully connected to avoid "closed before established" errors. A
      // call being ended for everyone (on close, or by End just before the window went) keeps its
      // socket until the server answers; the end closes it then.
      if (socket.connected && !endingRef.current) {
        socket.close();
      }
      // If not connected, let it fail silently - don't call close/disconnect
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const createPeerConnection = async (
    peerId: string,
    createOffer: boolean
  ): Promise<RTCPeerConnection> => {
    const pc = new RTCPeerConnection(ICE_SERVERS);

    pc.onicecandidate = event => {
      if (event.candidate) {
        socketRef.current?.emit('ice-candidate', {
          roomId: currentRoomRef.current,
          candidate: event.candidate.toJSON(),
          from: currentUserRef.current?.id,
          to: peerId,
        });
      }
    };

    pc.ontrack = event => {
      setRemoteStreams(prev => {
        const newMap = new Map(prev);
        newMap.set(peerId, event.streams[0]);
        return newMap;
      });
    };

    // Read the ref, not the captured state: this runs from mount-time socket handlers.
    const stream = localStreamRef.current;
    if (stream) {
      stream.getTracks().forEach(track => {
        pc.addTrack(track, stream);
      });
    }

    // A new connection to someone replaces the old one, which would otherwise keep running.
    peerConnectionsRef.current.get(peerId)?.close();
    peerConnectionsRef.current.set(peerId, pc);

    if (createOffer) {
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      socketRef.current?.emit('offer', {
        roomId: currentRoomRef.current,
        offer: pc.localDescription,
        from: currentUserRef.current?.id,
        to: peerId,
      });
    }

    return pc;
  };

  const startCall = useCallback(
    async (roomId: string, userId: string, userName: string) => {
      let acquiredStream: MediaStream | null = null;
      try {
        setError(null);
        currentRoomRef.current = roomId;
        currentUserRef.current = { id: userId, name: userName };
        roomRequestRef.current = 'create-room';

        if (!navigator.mediaDevices?.getUserMedia) {
          setError(
            'Video calls require HTTPS. Please access the dashboard via https:// or use localhost for testing.'
          );
          return;
        }

        const stream = await navigator.mediaDevices.getUserMedia({
          video: true,
          audio: true,
        });
        acquiredStream = stream;
        setStream(stream);

        if (socketRef.current && !socketRef.current.connected) {
          socketRef.current.connect();
        }

        socketRef.current?.emit('register', userId);

        askServer<{ roomId: string; success: boolean; participants?: Participant[]; error?: string }>(
          'create-room',
          { userId, userName, roomId },
          response => {
            if (response.success) {
              // Anyone already waiting (a farmer who opened the link first) is named on their tile.
              setParticipants(response.participants || []);
              setLive(true);
            } else {
              setError(response.error || 'Could not start the call. Please try again.');
            }
          }
        );
      } catch (err: unknown) {
        // Release the capture device on a failed start; otherwise the camera/mic stay on.
        if (acquiredStream) {
          acquiredStream.getTracks().forEach(track => track.stop());
          setStream(null);
        }
        setError((err as Error).message);
      }
    },
    [askServer, setLive]
  );

  const joinCall = useCallback(async (roomId: string, userId: string, userName: string) => {
    let acquiredStream: MediaStream | null = null;
    try {
      setError(null);
      currentRoomRef.current = roomId;
      currentUserRef.current = { id: userId, name: userName };
      roomRequestRef.current = 'join-room';

      if (!navigator.mediaDevices?.getUserMedia) {
        setError(
          'Video calls require HTTPS. Please access the dashboard via https:// or use localhost for testing.'
        );
        return;
      }

      const stream = await navigator.mediaDevices.getUserMedia({
        video: true,
        audio: true,
      });
      acquiredStream = stream;
      setStream(stream);

      if (socketRef.current && !socketRef.current.connected) {
        socketRef.current.connect();
      }

      socketRef.current?.emit('register', userId);

      askServer<{ success: boolean; participants?: Participant[]; error?: string }>(
        'join-room',
        { roomId, userId, userName },
        response => {
          if (response.success) {
            setParticipants(response.participants || []);
            setLive(true);
          } else {
            setError(joinRefusal(response.error));
          }
        }
      );
    } catch (err: unknown) {
      // Release the capture device on a failed join; otherwise camera/mic stay on.
      if (acquiredStream) {
        acquiredStream.getTracks().forEach(track => track.stop());
        setStream(null);
      }
      setError((err as Error).message);
    }
  }, [askServer, setLive]);

  const leaveCall = useCallback(() => {
    attemptRef.current += 1;
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      try { mediaRecorderRef.current.stop(); } catch { /* recorder already stopping */ }
    }
    // Read the ref so this callback can stay dependency-free and therefore safe to call
    // from a mount-scoped teardown.
    const stream = localStreamRef.current;
    if (stream) {
      stream.getTracks().forEach(track => track.stop());
      setStream(null);
    }

    peerConnectionsRef.current.forEach(pc => pc.close());
    peerConnectionsRef.current.clear();

    if (socketRef.current && currentRoomRef.current && currentUserRef.current) {
      socketRef.current.emit('leave-room', {
        roomId: currentRoomRef.current,
        userId: currentUserRef.current.id,
      });
      socketRef.current.disconnect();
    }

    setRemoteStreams(new Map());
    setRemoteCameraOff(new Set());
    setParticipants([]);
    setLive(false);
    currentRoomRef.current = null;
  }, [setLive]);

  const toggleAudio = useCallback(() => {
    if (localStream) {
      const audioTrack = localStream.getAudioTracks()[0];
      if (audioTrack) {
        audioTrack.enabled = !audioTrack.enabled;
        setIsAudioEnabled(audioTrack.enabled);
        socketRef.current?.emit('toggle-audio', {
          roomId: currentRoomRef.current,
          userId: currentUserRef.current?.id,
          enabled: audioTrack.enabled,
        });
      }
    }
  }, [localStream]);

  const toggleVideo = useCallback(() => {
    if (localStream) {
      const videoTrack = localStream.getVideoTracks()[0];
      if (videoTrack) {
        videoTrack.enabled = !videoTrack.enabled;
        setIsVideoEnabled(videoTrack.enabled);
        socketRef.current?.emit('toggle-video', {
          roomId: currentRoomRef.current,
          userId: currentUserRef.current?.id,
          enabled: videoTrack.enabled,
        });
      }
    }
  }, [localStream]);

  const endCall = useCallback(() => {
    const socket = socketRef.current;
    const roomId = currentRoomRef.current;
    const user = currentUserRef.current;
    if (socket && roomId && user) {
      // leaveCall below releases the camera and the peers but, with no room set, leaves this socket
      // open: it disconnects once the server has ended the call, unless a new call started meanwhile.
      currentRoomRef.current = null;
      endingRef.current = true;
      endForEveryone(socket, roomId, user.id, () => {
        endingRef.current = false;
        if (!currentRoomRef.current) socket.disconnect();
      });
    }
    leaveCall();
  }, [leaveCall]);

  const startRecording = useCallback(() => {
    if (!localStream || isRecording) return;
    try {
      const mimeType = MediaRecorder.isTypeSupported('video/webm;codecs=vp9') ? 'video/webm;codecs=vp9' : 'video/webm';
      const mr = new MediaRecorder(localStream, { mimeType });
      recordedChunksRef.current = [];
      mr.ondataavailable = e => { if (e.data.size > 0) recordedChunksRef.current.push(e.data); };
      mr.onstop = () => {
        const blob = new Blob(recordedChunksRef.current, { type: 'video/webm' });
        const url = URL.createObjectURL(blob);
        setRecordedUrl(prev => { if (prev) URL.revokeObjectURL(prev); return url; });
        setIsRecording(false);
      };
      mr.start(1000);
      mediaRecorderRef.current = mr;
      setIsRecording(true);
      setRecordedUrl(null);
    } catch (e) { setError((e as Error).message); }
  }, [localStream, isRecording]);

  const stopRecording = useCallback(() => {
    const mr = mediaRecorderRef.current;
    if (mr && mr.state !== 'inactive') mr.stop();
    else setIsRecording(false);
  }, []);

  const clearFrameNotice = useCallback(() => setFrameNotice(null), []);

  /** Tells everyone else in the call that a still of their video is being checked. */
  const announceFrameCapture = useCallback(() => {
    if (currentRoomRef.current) socketRef.current?.emit('frame-captured', { roomId: currentRoomRef.current });
  }, []);

  // Bandwidth adaptation logging: poll getStats every 8s while in call (top-notch observability)
  useEffect(() => {
    if (!isInCall) return;
    const id = setInterval(() => {
      for (const [peerId, pc] of peerConnectionsRef.current.entries()) {
        pc.getStats().then(stats => {
          const { inboundBytes, rtt } = extractInboundSample(stats);
          if (inboundBytes || rtt !== null) console.debug(`[webrtc stats] peer ${peerId.slice(0, 8)} bytes=${inboundBytes} rtt=${rtt}`);
          if (rtt !== null) applyBitrateTargets(peerConnectionsRef.current, rtt);
        }).catch(() => { /* stats unavailable this tick */ });
      }
    }, 8000);
    return () => clearInterval(id);
  }, [isInCall]);

  return {
    localStream,
    remoteStreams,
    isInCall,
    isAudioEnabled,
    isVideoEnabled,
    participants,
    startCall,
    joinCall,
    leaveCall,
    toggleAudio,
    toggleVideo,
    endCall,
    error,
    isRecording,
    recordedUrl,
    startRecording,
    stopRecording,
    frameNotice,
    clearFrameNotice,
    announceFrameCapture,
    remoteCameraOff,
  };
}
