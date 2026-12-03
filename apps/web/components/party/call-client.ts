// The signaling transport is deliberately separate from React and film playback.
// Host offers, guest answers; two transceivers allow toggling devices without renegotiation.
export type CallStatus = 'idle' | 'waiting' | 'connecting' | 'connected' | 'reconnecting';
type Kind = 'audio' | 'video';
type Signal = {
  mic: boolean;
  camera: boolean;
  description: RTCSessionDescriptionInit | null;
  candidates: RTCIceCandidateInit[];
};
type Exchange = { pair: string | null; peer: Signal | null; iceServers: RTCIceServer[] };
export type CallView = {
  status: CallStatus;
  mic: boolean;
  camera: boolean;
  pending: Kind | null;
  peerMic: boolean;
  peerCamera: boolean;
  local: MediaStream | null;
  remote: MediaStream | null;
  error: string;
};
export const emptyCall: CallView = {
  status: 'idle',
  mic: false,
  camera: false,
  pending: null,
  peerMic: false,
  peerCamera: false,
  local: null,
  remote: null,
  error: '',
};

export class CallClient {
  private readonly session = crypto.randomUUID();
  private readonly abort = new AbortController();
  private state = { ...emptyCall };
  private closed = false;
  private pair: string | null = null;
  private pc?: RTCPeerConnection;
  private timer?: ReturnType<typeof setTimeout>;
  private description: RTCSessionDescriptionInit | null = null;
  private candidates: RTCIceCandidateInit[] = [];
  private remoteCandidates = new Set<string>();
  private tracks: Partial<Record<Kind, MediaStreamTrack>> = {};
  private lastSuccess = Date.now();
  private connectingSince = 0;
  private disconnectSince = 0;

  constructor(
    private readonly path: string,
    private readonly host: boolean,
    private readonly changed: (view: CallView) => void,
  ) {}

  private update(patch: Partial<CallView>) {
    if (this.closed) return;
    this.state = { ...this.state, ...patch };
    this.changed(this.state);
  }

  start() {
    // Let the first async signaling response publish the initial status. This
    // keeps CallPanel effects from triggering a synchronous React state update.
    void this.poll();
  }

  private current(pc: RTCPeerConnection) {
    return !this.closed && this.pc === pc;
  }

  private async request(): Promise<Exchange> {
    const response = await fetch(this.path, {
      method: 'POST',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.any([this.abort.signal, AbortSignal.timeout(6000)]),
      body: JSON.stringify({
        session: this.session,
        pair: this.pair,
        mic: this.state.mic,
        camera: this.state.camera,
        description: this.description,
        candidates: this.candidates,
      }),
    });
    if ([400, 401, 403, 404, 409, 413].includes(response.status)) {
      const message =
        response.status === 409
          ? 'A call is already open in another tab. Close it and try again.'
          : 'This call is no longer available. Rejoin the room and try again.';
      this.stop(message);
      throw new Error(message);
    }
    if (!response.ok) throw new Error('Signaling unavailable.');
    return (await response.json()) as Exchange;
  }

  private async poll() {
    if (this.closed) return;
    let next = 850;
    try {
      const reply = await this.request();
      if (this.closed) return;
      this.lastSuccess = Date.now();
      await this.receive(reply);
      if (this.closed) return;
      this.update({
        peerMic: !!reply.peer?.mic,
        peerCamera: !!reply.peer?.camera,
        status: !reply.pair
          ? 'waiting'
          : this.pc?.connectionState === 'connected'
            ? 'connected'
            : this.pc?.connectionState === 'disconnected'
              ? 'reconnecting'
              : 'connecting',
      });
      if (
        this.pc &&
        this.pc.connectionState !== 'connected' &&
        ((this.disconnectSince && Date.now() - this.disconnectSince > 20_000) ||
          (!this.disconnectSince && Date.now() - this.connectingSince > 35_000))
      ) {
        this.stop('Could not establish the call. Try again; some networks require a TURN relay.');
      }
    } catch {
      if (this.closed) return;
      if (Date.now() - this.lastSuccess > 18_000) {
        this.stop('Call connection was lost. Your microphone and camera are off.');
      } else {
        this.update({ status: 'reconnecting' });
        next = 1500;
      }
    } finally {
      if (!this.closed) this.timer = setTimeout(() => void this.poll(), next);
    }
  }

  private resetPeer() {
    const pc = this.pc;
    this.pc = undefined;
    pc?.close();
    this.description = null;
    this.candidates = [];
    this.remoteCandidates.clear();
    this.disconnectSince = 0;
    this.update({ remote: null, peerMic: false, peerCamera: false });
  }

  private async receive(reply: Exchange) {
    if (reply.pair !== this.pair) {
      // If an existing partner leaves or the server restarts, stop capture immediately.
      if (this.pair) this.stopTracks();
      this.resetPeer();
      this.pair = reply.pair;
      if (reply.pair) await this.createPeer(reply.iceServers);
    }
    const pc = this.pc;
    if (!pc || !reply.peer || !this.current(pc)) return;
    try {
      const remote = reply.peer.description;
      if (remote && !pc.remoteDescription) {
        if (remote.type !== (this.host ? 'answer' : 'offer')) throw new Error('Unexpected signal');
        await pc.setRemoteDescription(remote);
        if (!this.current(pc)) return;
        if (!this.host) {
          for (const transceiver of pc.getTransceivers()) transceiver.direction = 'sendrecv';
          await this.attachTracks(pc);
          if (!this.current(pc)) return;
          const answer = await pc.createAnswer();
          await pc.setLocalDescription(answer);
          if (!this.current(pc)) return;
          this.description = answer;
        }
      }
      if (!pc.remoteDescription) return;
      for (const candidate of reply.peer.candidates) {
        if (!this.current(pc)) return;
        const key = JSON.stringify(candidate);
        if (this.remoteCandidates.has(key)) continue;
        await pc.addIceCandidate(candidate);
        this.remoteCandidates.add(key);
      }
    } catch {
      if (this.current(pc)) this.stop('The call could not be negotiated. Please join again.');
    }
  }

  private async createPeer(iceServers: RTCIceServer[]) {
    try {
      const pc = new RTCPeerConnection({ iceServers });
      this.pc = pc;
      this.connectingSince = Date.now();
      const remote = new MediaStream();
      this.update({ remote, status: 'connecting' });
      pc.ontrack = (event) => {
        if (this.current(pc) && !remote.getTrackById(event.track.id)) remote.addTrack(event.track);
      };
      pc.onicecandidate = (event) => {
        if (!this.current(pc) || !event.candidate?.candidate || this.candidates.length >= 48)
          return;
        const { candidate, sdpMid, sdpMLineIndex } = event.candidate;
        this.candidates.push({ candidate, sdpMid, sdpMLineIndex });
      };
      pc.onconnectionstatechange = () => {
        if (!this.current(pc)) return;
        if (pc.connectionState === 'failed') {
          this.stop('Call could not connect. Try again; a TURN relay may be needed.');
        } else if (pc.connectionState === 'connected') {
          this.disconnectSince = 0;
          this.update({ status: 'connected' });
        } else if (pc.connectionState === 'disconnected') {
          this.disconnectSince ||= Date.now();
          this.update({ status: 'reconnecting' });
        }
      };
      if (this.host) {
        pc.addTransceiver('audio', { direction: 'sendrecv' });
        pc.addTransceiver('video', { direction: 'sendrecv' });
        await this.attachTracks(pc);
        if (!this.current(pc)) return;
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        if (this.current(pc)) this.description = offer;
      }
    } catch {
      this.stop('Unable to start WebRTC on this device. Check your browser and try again.');
    }
  }

  private async attachTracks(pc: RTCPeerConnection) {
    await Promise.all(
      pc.getTransceivers().map((transceiver) => {
        const kind = transceiver.receiver.track.kind as Kind;
        return transceiver.sender.replaceTrack(this.tracks[kind] ?? null);
      }),
    );
  }

  private publishLocal() {
    const audio = this.tracks.audio;
    const video = this.tracks.video;
    const tracks = [audio, video].filter((track): track is MediaStreamTrack => !!track);
    this.update({
      mic: !!audio,
      camera: !!video,
      local: tracks.length ? new MediaStream(tracks) : null,
    });
  }

  async toggle(kind: Kind) {
    if (this.closed || this.state.pending) return;
    this.update({ pending: kind, error: '' });
    let captured: MediaStreamTrack | undefined;
    try {
      const track = this.tracks[kind];
      if (track) {
        delete this.tracks[kind];
        track.stop();
      } else {
        const pairAtRequest = this.pair;
        const stream = await navigator.mediaDevices.getUserMedia(
          kind === 'audio'
            ? {
                audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
                video: false,
              }
            : {
                audio: false,
                video: {
                  width: { ideal: 640 },
                  height: { ideal: 360 },
                  frameRate: { ideal: 24, max: 30 },
                },
              },
        );
        captured = stream.getTracks().find((item) => item.kind === kind);
        for (const item of stream.getTracks()) if (item !== captured) item.stop();
        if (this.closed || (pairAtRequest && pairAtRequest !== this.pair)) {
          captured?.stop();
          return;
        }
        if (!captured) throw new Error('No device');
        this.tracks[kind] = captured;
        const active = captured;
        active.onended = () => {
          if (this.tracks[kind] !== active) return;
          delete this.tracks[kind];
          this.publishLocal();
          if (this.pc) void this.attachTracks(this.pc).catch(() => undefined);
          this.update({
            error: `Your ${kind === 'audio' ? 'microphone' : 'camera'} was disconnected.`,
          });
        };
      }
      this.publishLocal();
      if (this.pc) await this.attachTracks(this.pc);
    } catch (error) {
      if (captured) {
        captured.stop();
        if (this.tracks[kind] === captured) delete this.tracks[kind];
      }
      if (!this.closed) {
        this.publishLocal();
        const label = kind === 'audio' ? 'microphone' : 'camera';
        this.update({
          error:
            error instanceof DOMException && error.name === 'NotAllowedError'
              ? `Allow ${label} access in your browser and try again.`
              : `Could not use your ${label}. Check that it is connected and available.`,
        });
      }
    } finally {
      this.update({ pending: null });
    }
  }

  private stopTracks() {
    for (const track of Object.values(this.tracks)) track.stop();
    this.tracks = {};
    this.publishLocal();
  }

  stop(error = '', notify = true) {
    if (this.closed) return;
    this.closed = true;
    this.abort.abort();
    clearTimeout(this.timer);
    this.stopTracks();
    this.resetPeer();
    // Best effort: the server lease also expires if the browser disappears.
    void fetch(this.path, {
      method: 'POST',
      keepalive: true,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ session: this.session, leave: true }),
    }).catch(() => undefined);
    if (notify) this.changed({ ...emptyCall, error });
  }
}
