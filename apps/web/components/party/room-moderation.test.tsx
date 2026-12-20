import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RoomModeration } from './room-moderation';
import type { Snapshot } from './protocol';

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
    groupCall: true,
  },
  participants: [
    { id: 'owner', name: 'Owner', role: 'owner', joinedAt: '2026-12-01T00:00:00Z' },
    { id: 'guest', name: 'Guest', role: 'participant', joinedAt: '2026-12-01T00:00:00Z' },
  ],
  maxParticipants: 8,
  invites: [],
  hostName: 'Owner',
  guestName: 'Guest',
  revision: 1,
  expiresAt: '2026-12-02T00:00:00Z',
  serverNow: 1,
  video: null,
  queue: [],
  playback: { playing: false, position: 0, changedAt: 1, revision: 0 },
  chat: [],
  reactions: [],
  typing: { host: false, guest: false, participants: [] },
  roomLocked: false,
  moderationLog: [],
};

function openPanel(container: HTMLElement) {
  const panel = container.querySelector('details');
  if (!panel) throw new Error('Moderation panel not found.');
  panel.open = true;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('RoomModeration', () => {
  it('sends lock and media changes without optimistic permission updates', async () => {
    const fetch = vi.fn(async () => Response.json({ ...snapshot, roomLocked: true }));
    vi.stubGlobal('fetch', fetch);
    const onSnapshot = vi.fn();
    const { container } = render(
      <RoomModeration path="/room" snapshot={snapshot} connected onSnapshot={onSnapshot} />,
    );
    openPanel(container);
    expect(screen.getByLabelText('Allow microphone for Owner')).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Lock room' }));
    await waitFor(() => expect(onSnapshot).toHaveBeenCalledOnce());
    expect(fetch).toHaveBeenCalledWith(
      '/room/moderation/lock',
      expect.objectContaining({ method: 'PATCH', body: JSON.stringify({ locked: true }) }),
    );
    const microphone = screen.getByLabelText('Allow microphone for Guest');
    await waitFor(() => expect(microphone).toBeEnabled());
    fireEvent.click(microphone);
    await waitFor(() => expect(onSnapshot).toHaveBeenCalledTimes(2));
    expect(fetch).toHaveBeenCalledWith(
      '/room/participants/guest/media',
      expect.objectContaining({
        method: 'PATCH',
        body: JSON.stringify({ source: 'microphone', allowed: false }),
      }),
    );
  });

  it('renders read-only restrictions for participants and hides the management log', () => {
    const guest: Snapshot = {
      ...snapshot,
      role: 'guest',
      participantId: 'guest',
      participantRole: 'participant',
      permissions: { ...snapshot.permissions, manageParticipants: false },
      participants: snapshot.participants.map((person) => ({
        ...person,
        mediaPermissions: { microphone: false, camera: true, screenShare: true },
      })),
      roomLocked: true,
    };
    const { container } = render(
      <RoomModeration path="/room" snapshot={guest} connected onSnapshot={vi.fn()} />,
    );
    openPanel(container);
    expect(screen.queryByRole('button', { name: 'Unlock room' })).not.toBeInTheDocument();
    expect(screen.queryByText('Recent moderation')).not.toBeInTheDocument();
    const microphone = screen.getByLabelText('Allow microphone for Guest');
    expect(microphone).not.toBeChecked();
    expect(microphone).toBeDisabled();
  });
});
