import { afterEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  const handlers = new Map<string, (...args: unknown[]) => void>();
  const localParticipant = {
    isMicrophoneEnabled: false,
    isCameraEnabled: false,
    isScreenShareEnabled: false,
    setMicrophoneEnabled: vi.fn(async (enabled: boolean) => {
      localParticipant.isMicrophoneEnabled = enabled;
    }),
    setCameraEnabled: vi.fn(async (enabled: boolean) => {
      localParticipant.isCameraEnabled = enabled;
    }),
    setScreenShareEnabled: vi.fn(async (enabled: boolean) => {
      localParticipant.isScreenShareEnabled = enabled;
    }),
  };
  const room = {
    localParticipant,
    remoteParticipants: new Map(),
    canPlaybackAudio: true,
    connect: vi.fn().mockResolvedValue(undefined),
    disconnect: vi.fn(),
    startAudio: vi.fn().mockResolvedValue(undefined),
    on: vi.fn((event: string, handler: (...args: unknown[]) => void) => {
      handlers.set(event, handler);
      return room;
    }),
  };
  // Room is instantiated with `new`; use a constructable implementation.
  const Room = vi.fn(function RoomMock() {
    return room;
  });
  return { handlers, localParticipant, room, Room };
});

vi.mock('livekit-client', () => ({
  Room: mocks.Room,
  RoomEvent: {
    ParticipantConnected: 'participantConnected',
    ParticipantDisconnected: 'participantDisconnected',
    TrackPublished: 'trackPublished',
    TrackUnpublished: 'trackUnpublished',
    TrackSubscribed: 'trackSubscribed',
    TrackUnsubscribed: 'trackUnsubscribed',
    TrackMuted: 'trackMuted',
    TrackUnmuted: 'trackUnmuted',
    LocalTrackPublished: 'localTrackPublished',
    LocalTrackUnpublished: 'localTrackUnpublished',
    ActiveSpeakersChanged: 'activeSpeakersChanged',
    AudioPlaybackStatusChanged: 'audioPlaybackChanged',
    Reconnecting: 'reconnecting',
    SignalReconnecting: 'signalReconnecting',
    Reconnected: 'reconnected',
    ConnectionStateChanged: 'connectionStateChanged',
    Disconnected: 'disconnected',
  },
  ConnectionState: {
    Connected: 'connected',
    Connecting: 'connecting',
    Disconnected: 'disconnected',
    Reconnecting: 'reconnecting',
    SignalReconnecting: 'signalReconnecting',
  },
}));

import { CallClient, emptyCall } from './call-client';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  mocks.handlers.clear();
  mocks.localParticipant.isMicrophoneEnabled = false;
  mocks.localParticipant.isCameraEnabled = false;
  mocks.localParticipant.isScreenShareEnabled = false;
  mocks.room.remoteParticipants.clear();
  mocks.room.canPlaybackAudio = true;
});

describe('LiveKit CallClient', () => {
  it('requests a short-lived media credential and connects to the configured SFU', async () => {
    const fetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          provider: 'livekit',
          url: 'ws://localhost:7880',
          token: 'x'.repeat(48),
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    vi.stubGlobal('fetch', fetch);
    const changed = vi.fn();
    const client = new CallClient('/api/party/rooms/room-id', changed);

    await client.start();

    expect(fetch).toHaveBeenCalledWith(
      '/api/party/rooms/room-id/call/token',
      expect.objectContaining({ method: 'POST', cache: 'no-store' }),
    );
    expect(mocks.room.connect).toHaveBeenCalledWith('ws://localhost:7880', 'x'.repeat(48), {
      autoSubscribe: true,
    });
    expect(changed).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'connected' }));
    client.stop();
    expect(mocks.room.disconnect).toHaveBeenCalledWith(true);
  });

  it('publishes and stops microphone, camera and screen-share tracks independently', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            provider: 'livekit',
            url: 'ws://localhost:7880',
            token: 'x'.repeat(48),
          }),
          { status: 200 },
        ),
      ),
    );
    const changed = vi.fn();
    const client = new CallClient('/api/party/rooms/room-id', changed);
    await client.start();

    await client.toggle('audio');
    expect(mocks.localParticipant.setMicrophoneEnabled).toHaveBeenLastCalledWith(true);
    expect(changed).toHaveBeenLastCalledWith(expect.objectContaining({ mic: true }));

    await client.toggle('video');
    expect(mocks.localParticipant.setCameraEnabled).toHaveBeenLastCalledWith(true);

    await client.toggle('screen');
    expect(mocks.localParticipant.setScreenShareEnabled).toHaveBeenLastCalledWith(true);

    await client.toggle('audio');
    expect(mocks.localParticipant.setMicrophoneEnabled).toHaveBeenLastCalledWith(false);
    expect(changed).toHaveBeenLastCalledWith(expect.objectContaining({ mic: false }));

    client.stop();
  });

  it('can leave and rejoin the lounge with a fresh token', async () => {
    const tokenResponse = (token: string) =>
      new Response(
        JSON.stringify({
          provider: 'livekit',
          url: 'ws://localhost:7880',
          token,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    const fetch = vi.fn(async () => tokenResponse('x'.repeat(48)));
    fetch
      .mockImplementationOnce(async () => tokenResponse('x'.repeat(48)))
      .mockImplementationOnce(async () => tokenResponse('y'.repeat(48)));
    vi.stubGlobal('fetch', fetch);
    const client = new CallClient('/api/party/rooms/room-id', vi.fn());

    await client.start();
    client.stop();
    await client.start();

    expect(fetch).toHaveBeenCalledTimes(2);
    expect(mocks.Room).toHaveBeenCalledTimes(2);
    expect(mocks.room.connect).toHaveBeenNthCalledWith(1, 'ws://localhost:7880', 'x'.repeat(48), {
      autoSubscribe: true,
    });
    expect(mocks.room.connect).toHaveBeenNthCalledWith(2, 'ws://localhost:7880', 'y'.repeat(48), {
      autoSubscribe: true,
    });
    client.stop();
  });

  it('surfaces an unavailable media service without retaining a connection', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ message: 'The group media service is unavailable.' }), {
          status: 503,
          headers: { 'Content-Type': 'application/json' },
        }),
      ),
    );
    const changed = vi.fn();
    const client = new CallClient('/api/party/rooms/room-id', changed);

    await client.start();

    expect(changed).toHaveBeenLastCalledWith(
      expect.objectContaining({
        status: 'error',
        error: 'The group media service is unavailable.',
      }),
    );
    expect(mocks.room.connect).not.toHaveBeenCalled();
    client.stop();
  });

  it('keeps the empty view shape stable after leaving', () => {
    const changed = vi.fn();
    const client = new CallClient('/api/party/rooms/room-id', changed);
    client.stop();
    expect(changed).toHaveBeenLastCalledWith(emptyCall);
  });
});
