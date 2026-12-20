import { ConnectionState, Room, RoomEvent, type Participant } from 'livekit-client';
import {
  defaultDevice,
  deviceFailure,
  emptyDevices,
  listDeviceOptions,
  supportsOutputSelection,
  type CallDeviceKind,
  type DeviceView,
} from './call-devices';
import {
  normalizeParticipantAudio,
  participantPlaybackVolume,
  type ParticipantAudioPreference,
} from './call-participant-audio';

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
  devices: DeviceView;
  participantAudio: ReadonlyMap<string, ParticipantAudioPreference>;
  participantAudioError: string;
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
  devices: emptyDevices,
  participantAudio: new Map(),
  participantAudioError: '',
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
  private generation = 0;
  private deviceScan = 0;
  private appliedDevices = { ...emptyDevices.selected };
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

  private isCurrent(room: Room, generation: number) {
    return !this.closed && this.room === room && this.generation === generation;
  }

  private updateDevices(patch: Partial<DeviceView>) {
    this.update({ devices: { ...this.state.devices, ...patch } });
  }

  // Enumeration must never open the microphone or camera to obtain labels.
  async refreshDevices() {
    const room = this.room;
    if (!room || this.closed) return;
    const generation = this.generation;
    const scan = ++this.deviceScan;
    const media = typeof navigator === 'undefined' ? undefined : navigator.mediaDevices;
    const outputSupported = supportsOutputSelection();
    if (!media || typeof media.enumerateDevices !== 'function') {
      this.updateDevices({ status: 'unavailable', outputSupported });
      return;
    }
    this.updateDevices({ status: 'loading', outputSupported });
    try {
      const devices = await media.enumerateDevices();
      if (!this.isCurrent(room, generation) || scan !== this.deviceScan) return;
      this.updateDevices({ options: listDeviceOptions(devices), status: 'ready' });
    } catch {
      if (!this.isCurrent(room, generation) || scan !== this.deviceScan) return;
      this.updateDevices({ status: 'error' });
    }
  }

  private async applyDevice(room: Room, kind: CallDeviceKind, id: string, generation: number) {
    const success = await room.switchActiveDevice(kind, id, id !== defaultDevice);
    if (!this.isCurrent(room, generation)) return false;
    if (!success) {
      throw new Error('The selected device could not be switched. Choose another device.');
    }
    this.appliedDevices = { ...this.appliedDevices, [kind]: id };
    return true;
  }

  async selectDevice(kind: CallDeviceKind, id: string) {
    const room = this.room;
    const devices = this.state.devices;
    if (
      !room ||
      this.closed ||
      this.state.status !== 'connected' ||
      this.state.pending ||
      devices.pending ||
      (kind === 'audiooutput' && !devices.outputSupported) ||
      !devices.options[kind].some((option) => option.id === id)
    )
      return;
    const generation = this.generation;
    const selected = { ...devices.selected, [kind]: id };
    const enabled =
      kind === 'audioinput'
        ? room.localParticipant.isMicrophoneEnabled
        : kind === 'videoinput'
          ? room.localParticipant.isCameraEnabled
          : true;

    // An input choice is only a preference while capture is disabled.
    // Applying a choice to a muted SDK track can restart capture.
    if (!enabled) {
      this.updateDevices({ selected, error: '' });
      return;
    }
    this.updateDevices({ pending: kind, error: '' });
    try {
      if (await this.applyDevice(room, kind, id, generation)) this.updateDevices({ selected });
    } catch (error) {
      if (this.isCurrent(room, generation)) this.updateDevices({ error: deviceFailure(error) });
    } finally {
      if (this.isCurrent(room, generation)) {
        this.updateDevices({ pending: null });
        this.refresh();
        void this.refreshDevices();
      }
    }
  }

  setParticipantAudio(identity: string, preference: ParticipantAudioPreference) {
    if (!this.room || this.closed || this.state.status !== 'connected') return;
    const participant = this.room.remoteParticipants.get(identity);
    if (!participant) return;

    const normalized = normalizeParticipantAudio(preference);
    try {
      participant.setVolume(participantPlaybackVolume(normalized));
      const participantAudio = new Map(this.state.participantAudio);
      participantAudio.set(identity, normalized);
      this.update({ participantAudio, participantAudioError: '' });
    } catch {
      this.update({ participantAudioError: 'Could not change participant audio. Try again.' });
    }
  }

  private restoreParticipantAudio() {
    const room = this.room;
    if (!room || this.closed) return;
    let failed = false;
    for (const [identity, participant] of room.remoteParticipants) {
      const preference = this.state.participantAudio.get(identity);
      if (!preference) continue;
      try {
        participant.setVolume(participantPlaybackVolume(preference));
      } catch {
        failed = true;
      }
    }
    this.update({
      participantAudioError: failed ? 'Could not restore participant audio. Try again.' : '',
    });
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
      if (this.closed) {
        const generation = this.generation;
        return this.startPromise
          .catch(() => undefined)
          .then(() => {
            if (this.closed && generation === this.generation) return this.start();
          });
      }
      return this.startPromise;
    }
    this.closed = false;
    const generation = ++this.generation;
    this.appliedDevices = { ...emptyDevices.selected };
    this.update({ ...emptyCall, status: 'connecting' });
    this.startPromise = this.connect(generation).finally(() => {
      this.startPromise = undefined;
    });
    return this.startPromise;
  }

  private async connect(generation: number) {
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
      if (this.closed || generation !== this.generation) return;

      room = new Room({
        adaptiveStream: true,
        dynacast: true,
      });
      this.room = room;

      const activeRoom = room;
      const isCurrent = () => this.isCurrent(activeRoom, generation);
      const refresh = () => {
        if (isCurrent()) this.refresh();
      };
      room
        .on(RoomEvent.ParticipantConnected, () => {
          if (!isCurrent()) return;
          this.restoreParticipantAudio();
          refresh();
        })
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
        .on(RoomEvent.ConnectionQualityChanged, refresh)
        .on(RoomEvent.MediaDevicesChanged, () => {
          if (isCurrent()) void this.refreshDevices();
        })
        .on(RoomEvent.AudioPlaybackStatusChanged, () => {
          if (isCurrent()) this.update({ audioPlaybackBlocked: !activeRoom.canPlaybackAudio });
        })
        .on(RoomEvent.Reconnecting, () => {
          if (isCurrent()) this.update({ status: 'reconnecting' });
        })
        .on(RoomEvent.SignalReconnecting, () => {
          if (isCurrent()) this.update({ status: 'reconnecting' });
        })
        .on(RoomEvent.Reconnected, () => {
          if (!isCurrent()) return;
          this.update({ status: 'connected', error: '' });
          this.restoreParticipantAudio();
          refresh();
          void this.refreshDevices();
        })
        .on(RoomEvent.ConnectionStateChanged, (state) => {
          if (!isCurrent()) return;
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
          if (!isCurrent()) return;
          this.room = undefined;
          this.update({
            status: 'error',
            pending: null,
            devices: emptyDevices,
            participantAudio: emptyCall.participantAudio,
            participantAudioError: '',
            audioPlaybackBlocked: false,
            participants: [],
            mic: false,
            camera: false,
            screen: false,
            error: 'The media connection ended. Reconnect to rejoin the lounge.',
          });
        });

      await room.connect(credentials.url, credentials.token, { autoSubscribe: true });
      if (!isCurrent()) {
        room.disconnect(true);
        return;
      }
      this.update({ status: 'connected', error: '' });
      this.refresh();
      void this.refreshDevices();
    } catch (error) {
      if (this.requestTimeout) clearTimeout(this.requestTimeout);
      this.requestTimeout = undefined;
      this.requestController = undefined;
      if (room && this.room === room) this.room = undefined;
      room?.disconnect(true);
      if (!this.closed && generation === this.generation) {
        this.update({
          status: 'error',
          pending: null,
          devices: emptyDevices,
          participantAudio: emptyCall.participantAudio,
          participantAudioError: '',
          audioPlaybackBlocked: false,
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
    if (
      !room ||
      this.closed ||
      this.state.pending ||
      this.state.devices.pending ||
      this.state.status !== 'connected'
    )
      return;
    const generation = this.generation;
    this.update({ pending: kind, error: '' });
    this.updateDevices({ error: '' });
    try {
      if (kind === 'screen') {
        await room.localParticipant.setScreenShareEnabled(
          !room.localParticipant.isScreenShareEnabled,
        );
      } else {
        const input = kind === 'audio' ? 'audioinput' : 'videoinput';
        const enabled =
          kind === 'audio'
            ? room.localParticipant.isMicrophoneEnabled
            : room.localParticipant.isCameraEnabled;
        const id = this.state.devices.selected[input];
        if (
          !enabled &&
          id !== defaultDevice &&
          this.state.devices.status === 'ready' &&
          !this.state.devices.options[input].some((option) => option.id === id)
        ) {
          throw new Error(
            'The selected device is unavailable. Refresh devices and choose another one.',
          );
        }
        if (!enabled && id !== this.appliedDevices[input]) {
          if (!(await this.applyDevice(room, input, id, generation))) return;
          if (this.state.status !== 'connected') return;
        }
        if (kind === 'audio') {
          await room.localParticipant.setMicrophoneEnabled(!enabled);
        } else {
          await room.localParticipant.setCameraEnabled(!enabled);
        }
      }
      if (this.isCurrent(room, generation)) this.refresh();
    } catch (error) {
      if (this.isCurrent(room, generation)) {
        this.refresh();
        this.update({ error: deviceFailure(error) });
      }
    } finally {
      if (this.isCurrent(room, generation)) {
        this.update({ pending: null });
        void this.refreshDevices();
      }
    }
  }

  async enableAudio() {
    const room = this.room;
    if (!room || this.closed) return;
    const generation = this.generation;
    try {
      await room.startAudio();
      if (this.isCurrent(room, generation))
        this.update({ audioPlaybackBlocked: !room.canPlaybackAudio, error: '' });
    } catch {
      if (this.isCurrent(room, generation))
        this.update({ error: 'Click Enable audio again after interacting with the page.' });
    }
  }

  stop() {
    this.generation++;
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
