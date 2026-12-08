import { afterEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { CallClient, emptyCall, type CallView } from './call-client';

function fakeTrack(kind: 'audio' | 'video') {
  return { kind, stop: vi.fn(), onended: null };
}

class FakeStream {
  constructor(private readonly tracks: unknown[] = []) {}
  getTracks() {
    return this.tracks;
  }
}

class FakePeerConnection {
  static instances: FakePeerConnection[] = [];
  connectionState = 'new';
  signalingState = 'stable';
  localDescription: RTCSessionDescriptionInit | null = null;
  remoteDescription: RTCSessionDescriptionInit | null = null;
  ontrack: ((event: RTCTrackEvent) => void) | null = null;
  onicecandidate: ((event: RTCPeerConnectionIceEvent) => void) | null = null;
  onconnectionstatechange: (() => void) | null = null;
  readonly offers: (RTCOfferOptions | undefined)[] = [];
  readonly restartIce = vi.fn();
  readonly setConfiguration = vi.fn();
  readonly transceivers = (['audio', 'video'] as const).map((kind) => ({
    receiver: { track: { kind } },
    sender: { replaceTrack: vi.fn().mockResolvedValue(undefined) },
    direction: 'sendrecv',
  }));

  constructor(readonly configuration: RTCConfiguration) {
    FakePeerConnection.instances.push(this);
  }

  addTransceiver(kind: 'audio' | 'video') {
    return this.transceivers.find((transceiver) => transceiver.receiver.track.kind === kind)!;
  }

  getTransceivers() {
    return this.transceivers;
  }

  async createOffer(options?: RTCOfferOptions) {
    this.offers.push(options);
    return { type: 'offer', sdp: `v=0\r\n${this.offers.length}` } as RTCSessionDescriptionInit;
  }

  async createAnswer() {
    return { type: 'answer', sdp: 'v=0\r\nanswer' } as RTCSessionDescriptionInit;
  }

  async setLocalDescription(description: RTCSessionDescriptionInit) {
    this.localDescription = description;
    this.signalingState = description.type === 'offer' ? 'have-local-offer' : 'stable';
  }

  async setRemoteDescription(description: RTCSessionDescriptionInit) {
    this.remoteDescription = description;
    this.signalingState = 'stable';
  }

  async addIceCandidate() {}
  close() {
    this.connectionState = 'closed';
  }
}

function setup() {
  let view: CallView = emptyCall;
  const getUserMedia = vi.fn();
  vi.stubGlobal('MediaStream', FakeStream);
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{}')));
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });
  const client = new CallClient('/call', true, (next) => {
    view = next;
  });
  return { client, getUserMedia, view: () => view };
}

afterEach(() => {
  FakePeerConnection.instances = [];
  vi.unstubAllGlobals();
});

describe('CallClient device lifecycle', () => {
  it('publishes the initial waiting status after the first signaling response', async () => {
    const { client, view } = setup();

    client.start();

    expect(view().status).toBe('idle');
    await vi.waitFor(() => expect(view().status).toBe('waiting'));
    client.stop();
  });

  it('only captures explicitly selected devices and releases them independently', async () => {
    const { client, getUserMedia, view } = setup();
    const audio = fakeTrack('audio');
    const video = fakeTrack('video');
    expect(getUserMedia).not.toHaveBeenCalled();
    getUserMedia.mockResolvedValueOnce(new FakeStream([audio]));
    await client.toggle('audio');
    expect(getUserMedia).toHaveBeenLastCalledWith({
      audio: expect.objectContaining({ echoCancellation: true }),
      video: false,
    });
    expect(view().mic).toBe(true);
    expect(view().camera).toBe(false);
    getUserMedia.mockResolvedValueOnce(new FakeStream([video]));
    await client.toggle('video');
    expect(view().camera).toBe(true);
    await client.toggle('audio');
    expect(audio.stop).toHaveBeenCalledOnce();
    expect(video.stop).not.toHaveBeenCalled();
    expect(view().mic).toBe(false);
    expect(view().camera).toBe(true);
    client.stop();
    expect(video.stop).toHaveBeenCalledOnce();
    expect(view()).toEqual(emptyCall);
  });

  it('stops a late permission result after leaving', async () => {
    const { client, getUserMedia, view } = setup();
    const track = fakeTrack('video');
    let resolveCapture!: (stream: FakeStream) => void;
    getUserMedia.mockReturnValue(
      new Promise<FakeStream>((resolve) => {
        resolveCapture = resolve;
      }),
    );
    const pending = client.toggle('video');
    client.stop();
    resolveCapture(new FakeStream([track]));
    await pending;
    expect(track.stop).toHaveBeenCalledOnce();
    expect(view()).toEqual(emptyCall);
  });

  it('handles denied permission without starting a device', async () => {
    const { client, getUserMedia, view } = setup();
    getUserMedia.mockRejectedValue(new DOMException('Denied', 'NotAllowedError'));
    await client.toggle('audio');
    expect(view().mic).toBe(false);
    expect(view().pending).toBeNull();
    expect(view().error).toMatch(/Allow microphone access/);
    client.stop();
  });

  it('restarts ICE with a fresh offer after the host peer connection fails', async () => {
    const pair = randomUUID();
    const { client, view } = setup();
    vi.stubGlobal('RTCPeerConnection', FakePeerConnection);
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            pair,
            peer: null,
            iceServers: [{ urls: ['stun:stun.example.test:3478'] }],
            iceTransportPolicy: 'all',
          }),
          { headers: { 'Content-Type': 'application/json' } },
        ),
      ),
    );

    client.start();
    await vi.waitFor(() => expect(view().status).toBe('connecting'));
    const peer = FakePeerConnection.instances[0];
    if (!peer) throw new Error('Fake peer connection was not created.');
    expect(peer.configuration.iceServers).toEqual([{ urls: ['stun:stun.example.test:3478'] }]);

    // A real host receives the guest answer before an established connection
    // can later fail. Move the fake signaling state to the stable equivalent.
    peer.signalingState = 'stable';
    peer.connectionState = 'failed';
    peer.onconnectionstatechange?.();

    await vi.waitFor(() => expect(peer.restartIce).toHaveBeenCalledOnce());
    await vi.waitFor(() => expect(peer.offers).toContainEqual({ iceRestart: true }));
    expect(peer.setConfiguration).toHaveBeenCalledWith({
      iceServers: [{ urls: ['stun:stun.example.test:3478'] }],
      iceTransportPolicy: 'all',
    });
    client.stop();
  });
});
