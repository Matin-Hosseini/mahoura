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
    switchActiveDevice: vi.fn<() => Promise<boolean>>().mockResolvedValue(true),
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
    ConnectionQualityChanged: 'connectionQualityChanged',
    MediaDevicesChanged: 'mediaDevicesChanged',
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

import { CallClient, emptyCall, type CallView } from './call-client';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  mocks.handlers.clear();
  mocks.localParticipant.isMicrophoneEnabled = false;
  mocks.localParticipant.isCameraEnabled = false;
  mocks.localParticipant.isScreenShareEnabled = false;
  mocks.room.remoteParticipants.clear();
  mocks.room.canPlaybackAudio = true;
  mocks.room.switchActiveDevice.mockReset().mockResolvedValue(true);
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

describe('lounge device selection', () => {
  function deviceSetup() {
    const devices = [
      { kind: 'audioinput', deviceId: 'mic-usb', label: 'USB mic' },
      { kind: 'videoinput', deviceId: 'cam-usb', label: 'USB camera' },
      { kind: 'audiooutput', deviceId: 'headphones', label: 'Headphones' },
    ];
    const enumerateDevices = vi.fn(async () => devices);
    const getUserMedia = vi.fn();
    vi.stubGlobal('navigator', { mediaDevices: { enumerateDevices, getUserMedia } });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json({
          provider: 'livekit',
          url: 'ws://localhost:7880',
          token: 'x'.repeat(48),
        }),
      ),
    );
    let view = emptyCall;
    const client = new CallClient('/api/party/rooms/room-id', (next: CallView) => {
      view = next;
    });
    return { client, enumerateDevices, getUserMedia, devices, view: () => view };
  }

  it('lists devices without capture and waits for explicit input activation', async () => {
    const { client, getUserMedia, view } = deviceSetup();
    await client.start();
    expect(view().devices.options.audioinput).toContainEqual({ id: 'mic-usb', label: 'USB mic' });
    await client.selectDevice('audioinput', 'mic-usb');
    await client.selectDevice('videoinput', 'cam-usb');
    expect(getUserMedia).not.toHaveBeenCalled();
    expect(mocks.room.switchActiveDevice).not.toHaveBeenCalled();
    expect(mocks.localParticipant.setMicrophoneEnabled).not.toHaveBeenCalled();
    expect(mocks.localParticipant.setCameraEnabled).not.toHaveBeenCalled();

    await client.toggle('audio');
    expect(mocks.room.switchActiveDevice).toHaveBeenLastCalledWith('audioinput', 'mic-usb', true);
    expect(mocks.localParticipant.setMicrophoneEnabled).toHaveBeenCalledWith(true);
    expect(view().mic).toBe(true);
    expect(view().camera).toBe(false);

    await client.toggle('video');
    expect(mocks.room.switchActiveDevice).toHaveBeenLastCalledWith('videoinput', 'cam-usb', true);
    expect(view().camera).toBe(true);
    client.stop();
  });

  it('switches an active input and retains the previous choice if switching fails', async () => {
    const { client, view } = deviceSetup();
    await client.start();
    await client.toggle('audio');
    await client.selectDevice('audioinput', 'mic-usb');
    expect(view().devices.selected.audioinput).toBe('mic-usb');
    mocks.room.switchActiveDevice.mockResolvedValueOnce(false);
    await client.selectDevice('audioinput', 'default');
    expect(mocks.room.switchActiveDevice).toHaveBeenLastCalledWith('audioinput', 'default', false);
    expect(view().devices.selected.audioinput).toBe('mic-usb');
    expect(view().devices.error).toContain('could not be switched');
    expect(view().devices.pending).toBeNull();
    expect(view().mic).toBe(true);
    client.stop();
  });

  it('switches supported lounge audio output without enabling local capture', async () => {
    vi.stubGlobal('HTMLMediaElement', { prototype: { setSinkId: vi.fn() } });
    const { client, view } = deviceSetup();
    await client.start();
    expect(view().devices.outputSupported).toBe(true);
    await client.selectDevice('audiooutput', 'headphones');
    expect(mocks.room.switchActiveDevice).toHaveBeenCalledWith('audiooutput', 'headphones', true);
    expect(view().devices.selected.audiooutput).toBe('headphones');
    expect(mocks.localParticipant.setMicrophoneEnabled).not.toHaveBeenCalled();
    client.stop();
  });

  it('refreshes hardware changes without silently replacing a selection', async () => {
    const { client, devices, enumerateDevices, view } = deviceSetup();
    await client.start();
    await client.selectDevice('audioinput', 'mic-usb');
    enumerateDevices.mockResolvedValueOnce(devices.filter((item) => item.deviceId !== 'mic-usb'));
    mocks.handlers.get('mediaDevicesChanged')?.();
    await Promise.resolve();
    expect(view().devices.options.audioinput).toEqual([{ id: 'default', label: 'System default' }]);
    expect(view().devices.selected.audioinput).toBe('mic-usb');
    await client.toggle('audio');
    expect(mocks.localParticipant.setMicrophoneEnabled).not.toHaveBeenCalled();
    expect(view().error).toContain('unavailable');
    expect(mocks.room.switchActiveDevice).not.toHaveBeenCalled();
    client.stop();
  });

  it('refreshes devices after a media reconnection and keeps the selected input', async () => {
    const { client, enumerateDevices, view } = deviceSetup();
    await client.start();
    await client.selectDevice('videoinput', 'cam-usb');
    const scans = enumerateDevices.mock.calls.length;
    mocks.handlers.get('reconnecting')?.();
    expect(view().status).toBe('reconnecting');
    mocks.handlers.get('reconnected')?.();
    await Promise.resolve();
    expect(view().status).toBe('connected');
    expect(view().devices.selected.videoinput).toBe('cam-usb');
    expect(enumerateDevices).toHaveBeenCalledTimes(scans + 1);
    expect(mocks.localParticipant.setCameraEnabled).not.toHaveBeenCalled();
    client.stop();
  });

  it('ignores a device change that finishes after the user leaves and rejoins', async () => {
    const { client, view } = deviceSetup();
    await client.start();
    await client.toggle('audio');
    let complete!: (result: boolean) => void;
    mocks.room.switchActiveDevice.mockReturnValueOnce(
      new Promise<boolean>((resolve) => {
        complete = resolve;
      }),
    );
    const pending = client.selectDevice('audioinput', 'mic-usb');
    expect(view().devices.pending).toBe('audioinput');
    const oldHandler = mocks.handlers.get('reconnected');
    client.stop();
    mocks.localParticipant.isMicrophoneEnabled = false;
    await client.start();
    complete(true);
    await pending;
    oldHandler?.();
    expect(view().devices.selected.audioinput).toBe('default');
    expect(view().devices.pending).toBeNull();
    expect(view().mic).toBe(false);
    client.stop();
  });
});

describe('lounge participant audio', () => {
  function audioSetup() {
    const alice = { identity: 'alice', setVolume: vi.fn() };
    const bob = { identity: 'bob', setVolume: vi.fn() };
    mocks.room.remoteParticipants.set(alice.identity, alice);
    mocks.room.remoteParticipants.set(bob.identity, bob);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json({
          provider: 'livekit',
          url: 'ws://localhost:7880',
          token: 'x'.repeat(48),
        }),
      ),
    );
    let view = emptyCall;
    const client = new CallClient('/api/party/rooms/room-id', (next: CallView) => {
      view = next;
    });
    return { client, alice, bob, view: () => view };
  }

  it('changes only the selected voice and restores its volume on local unmute', async () => {
    const { client, alice, bob, view } = audioSetup();
    await client.start();
    client.setParticipantAudio('alice', { volume: 35, muted: false });
    expect(alice.setVolume).toHaveBeenLastCalledWith(0.35);
    client.setParticipantAudio('alice', { volume: 35, muted: true });
    expect(alice.setVolume).toHaveBeenLastCalledWith(0);
    expect(view().participantAudio.get('alice')).toEqual({ volume: 35, muted: true });
    client.setParticipantAudio('alice', { volume: 35, muted: false });
    expect(alice.setVolume).toHaveBeenLastCalledWith(0.35);
    client.setParticipantAudio('missing', { volume: 10, muted: true });
    expect(view().participantAudio.has('missing')).toBe(false);
    expect(bob.setVolume).not.toHaveBeenCalled();
    expect(mocks.localParticipant.setMicrophoneEnabled).not.toHaveBeenCalled();
    client.stop();
  });

  it('restores preferences to replacement participants after media reconnection', async () => {
    const { client, view } = audioSetup();
    await client.start();
    client.setParticipantAudio('alice', { volume: 45, muted: true });
    mocks.handlers.get('reconnecting')?.();
    client.setParticipantAudio('alice', { volume: 100, muted: false });
    const replacement = { identity: 'alice', setVolume: vi.fn() };
    mocks.room.remoteParticipants.set('alice', replacement);
    mocks.handlers.get('reconnected')?.();
    expect(replacement.setVolume).toHaveBeenCalledWith(0);
    expect(view().participantAudio.get('alice')).toEqual({ volume: 45, muted: true });

    client.stop();
    expect(view().participantAudio.size).toBe(0);
    await client.start();
    expect(view().participantAudio.size).toBe(0);
    client.stop();
  });

  it('does not commit a failed audio change and publishes quality updates', async () => {
    const { client, alice, view } = audioSetup();
    await client.start();
    client.setParticipantAudio('alice', { volume: 50, muted: false });
    alice.setVolume.mockImplementationOnce(() => {
      throw new Error('Audio playback unavailable');
    });
    client.setParticipantAudio('alice', { volume: 10, muted: true });
    expect(view().participantAudio.get('alice')).toEqual({ volume: 50, muted: false });
    expect(view().participantAudioError).toContain('Could not change participant audio');
    const before = view();
    mocks.handlers.get('connectionQualityChanged')?.();
    expect(view()).not.toBe(before);
    client.stop();
  });
});
