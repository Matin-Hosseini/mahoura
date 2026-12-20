import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CreateRoom } from './create-room';

const { push } = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push }) }));

afterEach(() => {
  vi.unstubAllGlobals();
  push.mockClear();
});

describe('CreateRoom', () => {
  it('creates a room with a selected participant capacity and navigates to it', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response(JSON.stringify({ id: 'room-id' }), { status: 201 }));
    vi.stubGlobal('fetch', fetchMock);
    const user = userEvent.setup();
    render(<CreateRoom />);
    const button = screen.getByRole('button', { name: /create a room/i });
    expect(button).toBeDisabled();
    expect(screen.getByRole('link', { name: 'MaHoura home' })).toHaveAttribute('href', '/');
    await user.type(screen.getByLabelText('Your name'), 'Host');
    expect(screen.queryByLabelText(/host access code/i)).not.toBeInTheDocument();
    await user.click(button);
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/party/rooms',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ name: 'Host', maxParticipants: 8 }),
      }),
    );
    expect(push).toHaveBeenCalledWith('/room/room-id');
  });

  it('sends a custom room capacity', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response(JSON.stringify({ id: 'room-id' }), { status: 201 }));
    vi.stubGlobal('fetch', fetchMock);
    const user = userEvent.setup();
    render(<CreateRoom />);
    await user.type(screen.getByLabelText('Your name'), 'Host');
    await user.selectOptions(screen.getByLabelText('Room capacity'), '4');
    await user.click(screen.getByRole('button', { name: /create a room/i }));
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/party/rooms',
      expect.objectContaining({ body: JSON.stringify({ name: 'Host', maxParticipants: 4 }) }),
    );
  });

  it('shows a server error and allows the user to retry', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          new Response(JSON.stringify({ message: 'Room creation failed.' }), { status: 503 }),
        ),
    );
    const user = userEvent.setup();
    render(<CreateRoom />);
    await user.type(screen.getByLabelText('Your name'), 'Host');
    const button = screen.getByRole('button', { name: 'Create a room' });
    await user.click(button);
    expect(await screen.findByRole('alert')).toHaveTextContent('Room creation failed.');
    expect(button).toBeEnabled();
    expect(push).not.toHaveBeenCalled();
  });
});
