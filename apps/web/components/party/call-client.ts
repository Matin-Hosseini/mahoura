import { ConnectionState, Room, RoomEvent, type Participant } from 'livekit-client';

export type CallStatus = 'idle' | 'connecting' | 'connected' | 'reconnecting' | 'error';
export type CallKind = 'audio' | 'video' | 'screen';

export type CallView = {
  status: CallStatus;
  mic: boolean;
  camera: boolean;
  screen: boolean;
  pending: CallKind | null;
  participants: Participant[];
  audioPlaybackBlocked: boolean;
  error: string;
};

export const emptyCall: CallView = {
  status: 'idle',
  mic: false,
  camera: false,
  screen: false,
  pending: null,
  participants: [],
  audioPlaybackBlocked: false,
  error: '',
};

/**
 * Owns one LiveKit room connection. It is intentionally independent of the
 * Watch Party SSE lifecycle so a transient room-state reconnect cannot tear
 * down healthy media tracks.
 */
export class CallClient {
  private room?: Room;
  private closed = false;
  private startPromise?: Promise<void>;
  private requestController?: AbortController;
  private requestTimeout?: ReturnType<typeof setTimeout>;
  private state: CallView = { ...emptyCall };

  constructor(
    private readonly path: string,
    private readonly changed: (view: CallView) => void,
  ) {}

  private update(patch: Partial<CallView>) {
    if (this.closed) return;
    this.state = { ...this.state, ...patch };
    this.changed(this.state);
  }

  private refresh() {
    const room = this.room;
    if (!room || this.closed) return;
    const local = room.localParticipant;
    this.update({
      participants: [local, ...room.remoteParticipants.values()],
      mic: local.isMicrophoneEnabled,
      camera: local.isCameraEnabled,
      screen: local.isScreenShareEnabled,
      audioPlaybackBlocked: !room.canPlaybackAudio,
    });
  }

  start(): Promise<void> {
    if (this.room) return Promise.resolve();
    if (this.startPromise) {
      if (this.closed) return this.startPromise.catch(() => undefined).then(() => this.start());
      return this.startPromise;
    }
    this.closed = false;
    this.update({ ...emptyCall, status: 'connecting' });
    this.startPromise = this.connect().finally(() => {
      this.startPromise = undefined;
    });
    return this.startPromise;
  }

  private async connect() {
    let room: Room | undefined;
    try {
      const requestController = new AbortController();
      this.requestController = requestController;
      this.requestTimeout = setTimeout(() => requestController.abort(), 12_000);
      let response: Response;
      try {
        response = await fetch(`${this.path}/call/token`, {
          method: 'POST',
          cache: 'no-store',
          credentials: 'same-origin',
          headers: { Accept: 'application/json' },
          signal: requestController.signal,
        });
      } finally {
        if (this.requestTimeout) clearTimeout(this.requestTimeout);
        this.requestTimeout = undefined;
        this.requestController = undefined;
      }
      if (!response.ok) {
        let message = `Could not join the media room (${response.status}).`;
        try {
          const body = (await response.json()) as { message?: unknown };
          if (typeof body.message === 'string') message = body.message;
        } catch {
          // Keep the safe status-based message for non-JSON proxy responses.
        }
        throw new Error(message);
      }

      const credentials = (await response.json()) as {
        provider?: string;
        url?: string;
        token?: string;
      };
      if (
        credentials.provider !== 'livekit' ||
        typeof credentials.url !== 'string' ||
        !/^wss?:\/\//.test(credentials.url) ||
        typeof credentials.token !== 'string' ||
        credentials.token.length < 32
      ) {
        throw new Error('The media server returned an invalid connection credential.');
      }
      if (this.closed) return;

      room = new Room({
        adaptiveStream: true,
        dynacast: true,
      });
      this.room = room;

      const refresh = () => this.refresh();
      room
        .on(RoomEvent.ParticipantConnected, refresh)
        .on(RoomEvent.ParticipantDisconnected, refresh)
        .on(RoomEvent.TrackPublished, refresh)
        .on(RoomEvent.TrackUnpublished, refresh)
        .on(RoomEvent.TrackSubscribed, refresh)
        .on(RoomEvent.TrackUnsubscribed, refresh)
        .on(RoomEvent.TrackMuted, refresh)
        .on(RoomEvent.TrackUnmuted, refresh)
        .on(RoomEvent.LocalTrackPublished, refresh)
        .on(RoomEvent.LocalTrackUnpublished, refresh)
        .on(RoomEvent.ActiveSpeakersChanged, refresh)
        .on(RoomEvent.AudioPlaybackStatusChanged, () => {
          if (this.room === room) this.update({ audioPlaybackBlocked: !room!.canPlaybackAudio });
        })
        .on(RoomEvent.Reconnecting, () => this.update({ status: 'reconnecting' }))
        .on(RoomEvent.SignalReconnecting, () => this.update({ status: 'reconnecting' }))
        .on(RoomEvent.Reconnected, () => {
          this.update({ status: 'connected', error: '' });
          refresh();
        })
        .on(RoomEvent.ConnectionStateChanged, (state) => {
          if (state === ConnectionState.Connected) {
            this.update({ status: 'connected', error: '' });
            refresh();
          } else if (
            state === ConnectionState.Reconnecting ||
            state === ConnectionState.SignalReconnecting
          ) {
            this.update({ status: 'reconnecting' });
          } else if (state === ConnectionState.Connecting) {
            this.update({ status: 'connecting' });
          }
        })
        .on(RoomEvent.Disconnected, () => {
          if (this.closed || this.room !== room) return;
          this.room = undefined;
          this.update({
            status: 'error',
            participants: [],
            mic: false,
            camera: false,
            screen: false,
            error: 'The media connection ended. Reconnect to rejoin the lounge.',
          });
        });

      await room.connect(credentials.url, credentials.token, { autoSubscribe: true });
      if (this.closed) {
        room.disconnect(true);
        return;
      }
      this.update({ status: 'connected', error: '' });
      this.refresh();
    } catch (error) {
      if (this.requestTimeout) clearTimeout(this.requestTimeout);
      this.requestTimeout = undefined;
      this.requestController = undefined;
      if (room && this.room === room) this.room = undefined;
      room?.disconnect(true);
      if (!this.closed) {
        this.update({
          status: 'error',
          participants: [],
          mic: false,
          camera: false,
          screen: false,
          error:
            error instanceof Error
              ? error.message
              : 'The media server could not be reached. Please try again.',
        });
      }
    }
  }

  async toggle(kind: CallKind) {
    const room = this.room;
    if (!room || this.closed || this.state.pending || this.state.status !== 'connected') return;
    this.update({ pending: kind, error: '' });
    try {
      if (kind === 'audio') {
        await room.localParticipant.setMicrophoneEnabled(
          !room.localParticipant.isMicrophoneEnabled,
        );
      } else if (kind === 'video') {
        await room.localParticipant.setCameraEnabled(!room.localParticipant.isCameraEnabled);
      } else {
        await room.localParticipant.setScreenShareEnabled(
          !room.localParticipant.isScreenShareEnabled,
        );
      }
      this.refresh();
    } catch (error) {
      this.update({
        error:
          error instanceof Error
            ? error.message
            : 'The selected media device could not be enabled.',
      });
    } finally {
      this.update({ pending: null });
    }
  }

  async enableAudio() {
    const room = this.room;
    if (!room || this.closed) return;
    try {
      await room.startAudio();
      this.update({ audioPlaybackBlocked: !room.canPlaybackAudio, error: '' });
    } catch {
      this.update({ error: 'Click Enable audio again after interacting with the page.' });
    }
  }

  stop() {
    if (this.closed) return;
    this.closed = true;
    this.requestController?.abort();
    this.requestController = undefined;
    if (this.requestTimeout) clearTimeout(this.requestTimeout);
    this.requestTimeout = undefined;
    const room = this.room;
    this.room = undefined;
    room?.disconnect(true);
    this.state = { ...emptyCall };
    this.changed(this.state);
  }
}
