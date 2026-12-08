import { afterEach, describe, expect, it, vi } from 'vitest';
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

afterEach(() => vi.unstubAllGlobals());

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
});
