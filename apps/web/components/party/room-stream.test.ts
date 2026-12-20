import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { followRoom } from './room-stream';

const streams: FakeStream[] = [];
class FakeStream {
  close = vi.fn();
  onmessage?: (event: MessageEvent<string>) => void;
  onerror?: () => void;
  constructor() {
    streams.push(this);
  }
  send(revision: number) {
    this.onmessage?.(
      new MessageEvent('message', {
        data: JSON.stringify({ revision, serverNow: revision * 100, playback: {} }),
      }),
    );
  }
}

const handlers = {
  accept: vi.fn((state: { revision: number }) => state.revision >= 2),
  connection: vi.fn(),
  ended: vi.fn(),
};
let dispose: () => void;
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('EventSource', FakeStream);
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json({})),
  );
  dispose = followRoom('/room', handlers);
});
afterEach(() => {
  dispose();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  streams.length = 0;
});

describe('room event recovery', () => {
  it('ignores a closed stream and stale snapshots until a fresh update arrives', () => {
    const first = streams[0]!;
    first.send(2);
    first.onerror?.();
    expect(first.close).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(1000);
    first.send(8);
    streams[1]!.send(1);
    expect(handlers.connection.mock.calls).toEqual([[true], [false]]);
    streams[1]!.send(3);
    expect(handlers.connection).toHaveBeenLastCalledWith(true);
    expect(handlers.accept).toHaveBeenCalledTimes(3);
  });

  it('replaces a silent connection, handles offline/online and disposes all timers', () => {
    streams[0]!.send(2);
    vi.advanceTimersByTime(9000);
    expect(streams).toHaveLength(2);
    expect(handlers.connection).toHaveBeenLastCalledWith(false);
    window.dispatchEvent(new Event('offline'));
    vi.advanceTimersByTime(30000);
    expect(streams).toHaveLength(2);
    window.dispatchEvent(new Event('online'));
    expect(streams).toHaveLength(3);
    dispose();
    vi.advanceTimersByTime(30000);
    window.dispatchEvent(new Event('online'));
    expect(streams).toHaveLength(3);
    expect(streams[2]!.close).toHaveBeenCalledOnce();
  });

  it('stops retrying on revoked membership', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({}, { status: 401 }));
    streams[0]!.onerror?.();
    await vi.advanceTimersByTimeAsync(10000);
    expect(handlers.ended).toHaveBeenCalledWith('Your room membership is no longer active.');
    expect(streams).toHaveLength(1);
  });
});
