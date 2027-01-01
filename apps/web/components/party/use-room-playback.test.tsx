import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { Snapshot } from './protocol';
import { useRoomPlayback } from './use-room-playback';

vi.mock('./room-stream', () => ({ followRoom: vi.fn(() => () => undefined) }));

afterEach(() => {
  vi.unstubAllGlobals();
});

it('rejects stale snapshots but accepts a newer revision even with an older timestamp', async () => {
  const snapshot: Snapshot = {
    id: 'room',
    role: 'host',
    participantId: 'owner',
    participantRole: 'owner',
    permissions: {
      manageMedia: true,
      manageParticipants: true,
      createInvites: true,
      closeRoom: true,
      groupCall: false,
    },
    participants: [],
    maxParticipants: 8,
    invites: [],
    hostName: 'Host',
    guestName: null,
    revision: 3,
    expiresAt: '2027-01-01T00:00:00Z',
    serverNow: 3000,
    video: null,
    queue: [],
    playback: { playing: false, position: 0, changedAt: 3000, revision: 1 },
    chat: [],
    reactions: [],
    typing: { host: false, guest: false, participants: [] },
  };
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json(snapshot)),
  );
  const options = {
    path: '/api/party/rooms/room',
    setError: vi.fn(),
    setBusy: vi.fn(),
    report: vi.fn(),
  };
  const { result } = renderHook(() => useRoomPlayback(options));
  await waitFor(() => expect(result.current.snapshot?.revision).toBe(3));
  act(() => {
    expect(result.current.accept({ ...snapshot, revision: 2, serverNow: 4000 })).toBe(false);
    expect(result.current.accept({ ...snapshot, serverNow: 2999 })).toBe(false);
    expect(result.current.accept({ ...snapshot, revision: 4, serverNow: 2999 })).toBe(true);
  });
  expect(result.current.snapshot?.revision).toBe(4);
});
