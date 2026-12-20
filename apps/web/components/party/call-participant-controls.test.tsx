import { fireEvent, render, screen } from '@testing-library/react';
import { ConnectionQuality } from 'livekit-client';
import { describe, expect, it, vi } from 'vitest';
import { CallParticipantControls } from './call-participant-controls';

const participants = [
  { identity: 'self', name: 'Owner', isLocal: true, connectionQuality: ConnectionQuality.Good },
  { identity: 'guest', name: 'Guest', isLocal: false, connectionQuality: ConnectionQuality.Poor },
];

describe('CallParticipantControls', () => {
  it('provides local playback controls for remote participants only', () => {
    const onChange = vi.fn();
    const { container } = render(
      <CallParticipantControls
        participants={participants}
        preferences={new Map([['guest', { volume: 35, muted: false }]])}
        fallbackName="Owner"
        disabled={false}
        reconnecting={false}
        error=""
        onChange={onChange}
      />,
    );
    const details = container.querySelector('details');
    if (!details) throw new Error('Participant controls are missing.');
    details.open = true;

    expect(screen.getByText('Owner (You)')).toBeInTheDocument();
    expect(screen.getByText('Poor')).toBeInTheDocument();
    expect(screen.queryByRole('slider', { name: 'Volume for Owner' })).not.toBeInTheDocument();
    const slider = screen.getByRole('slider', { name: 'Volume for Guest' });
    expect(slider).toHaveValue('35');
    fireEvent.change(slider, { target: { value: '60' } });
    expect(onChange).toHaveBeenLastCalledWith('guest', { volume: 60, muted: false });
    fireEvent.click(screen.getByRole('button', { name: 'Mute Guest locally' }));
    expect(onChange).toHaveBeenLastCalledWith('guest', { volume: 35, muted: true });
  });

  it('retains the visible level while muted and locks controls during recovery', () => {
    const { container } = render(
      <CallParticipantControls
        participants={participants}
        preferences={new Map([['guest', { volume: 35, muted: true }]])}
        fallbackName="Owner"
        disabled
        reconnecting
        error=""
        onChange={vi.fn()}
      />,
    );
    const details = container.querySelector('details');
    if (!details) throw new Error('Participant controls are missing.');
    details.open = true;

    expect(screen.getByRole('slider', { name: 'Volume for Guest' })).toBeDisabled();
    expect(screen.getByRole('slider', { name: 'Volume for Guest' })).toHaveValue('35');
    const mute = screen.getByRole('button', { name: 'Mute Guest locally' });
    expect(mute).toBeDisabled();
    expect(mute).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('status')).toHaveTextContent('Reconnecting');
    expect(screen.queryByText('Poor')).not.toBeInTheDocument();
  });
});
