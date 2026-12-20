import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { WatchRoom } from './watch-room';
import { CallClient } from './call-client';

vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: vi.fn() }) }));

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('holds locally, reports recovery, then follows a fresh snapshot without sending playback commands', async () => {
  const snapshot = {
    id: 'cinema',
    revision: 1,
    serverNow: 1000,
    participantId: 'me',
    participantRole: 'participant',
    participants: [
      { id: 'me', name: 'Sam' },
      { id: 'host', name: 'Alex' },
    ],
    maxParticipants: 8,
    permissions: { groupCall: true },
    typing: { participants: [] },
    chat: [],
    reactions: [],
    queue: [],
    video: { ready: true, version: 3, name: 'Film' },
    playback: { playing: true, position: 20, changedAt: 1000, revision: 2 },
  };
  const path = '/api/party/rooms/cinema';
  const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async (url) =>
    Response.json(url === path ? snapshot : { ok: true }),
  );
  vi.stubGlobal('fetch', fetchMock);
  const streams: { onmessage?: (event: MessageEvent<string>) => void }[] = [];
  vi.stubGlobal(
    'EventSource',
    class {
      onmessage?: (event: MessageEvent<string>) => void;
      constructor() {
        streams.push(this);
      }
      close() {}
    },
  );
  const update = async (data: object) => {
    await act(async () => {
      streams.at(-1)?.onmessage?.(new MessageEvent('message', { data: JSON.stringify(data) }));
    });
  };
  const join = vi.spyOn(CallClient.prototype, 'start').mockResolvedValue();
  const leave = vi.spyOn(CallClient.prototype, 'stop').mockImplementation(() => undefined);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  const consoleError = vi.spyOn(console, 'error');
  const { container } = render(<WatchRoom id="cinema" />);
  await screen.findByText('Reconnecting to the room…');
  const video = container.querySelector('video')!;
  let paused = true;
  let readyState = 4;
  Object.defineProperties(video, {
    duration: { value: 120 },
    paused: { get: () => paused },
    readyState: { get: () => readyState },
    play: {
      value: async () => {
        paused = false;
      },
    },
    pause: {
      value: () => {
        paused = true;
      },
    },
  });
  fireEvent.loadedMetadata(video);
  expect(paused).toBe(true);
  vi.useFakeTimers();
  await update(snapshot);
  expect(paused).toBe(false);
  expect(video.currentTime).toBeCloseTo(20);
  readyState = 2;
  fireEvent.waiting(video);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(900);
  });
  await update({
    ...snapshot,
    revision: 2,
    serverNow: 1900,
    playback: { ...snapshot.playback, position: 20.9, changedAt: 11900, buffering: ['me'] },
  });
  expect(paused).toBe(true);
  expect(screen.getByText(/The room is waiting/)).toBeVisible();
  expect(screen.getByRole('button', { name: 'Pause' })).toBeEnabled();
  readyState = 4;
  await act(async () => {
    fireEvent.canPlay(video);
  });
  expect(
    fetchMock.mock.calls
      .filter(([url]) => url.endsWith('/buffering'))
      .map(([, init]) => init?.body),
  ).toEqual(
    [true, false].map((waiting) =>
      JSON.stringify({ waiting, version: 3, expectedPlaybackRevision: 2 }),
    ),
  );
  await update({
    ...snapshot,
    revision: 3,
    serverNow: 3000,
    playback: { ...snapshot.playback, changedAt: 3000, position: 20.9 },
  });
  expect(paused).toBe(false);
  fireEvent(window, new Event('offline'));
  expect(paused).toBe(true);
  fireEvent(window, new Event('online'));
  await update(snapshot);
  expect(screen.getByRole('button', { name: 'Pause' })).toBeDisabled();
  await update({
    ...snapshot,
    revision: 4,
    serverNow: 12000,
    playback: { ...snapshot.playback, changedAt: 3000, position: 20.9 },
  });
  expect(video.currentTime).toBeCloseTo(29.9);
  expect(paused).toBe(false);
  expect(fetchMock.mock.calls.some(([url]) => url.endsWith('/playback'))).toBe(false);
  expect(join).toHaveBeenCalledOnce();
  expect(leave).not.toHaveBeenCalled();
  expect(consoleError.mock.calls.some(([message]) => String(message).includes('same key'))).toBe(
    false,
  );
});
