import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { RoomViewControls } from './room-view-controls';

describe('RoomViewControls', () => {
  it('exposes local view actions and their accessible state', () => {
    const onChat = vi.fn();
    const onTheater = vi.fn();
    const { rerender } = render(
      <RoomViewControls chatVisible theater={false} onChat={onChat} onTheater={onTheater} />,
    );
    const chat = screen.getByRole('button', { name: 'Hide chat' });
    const focus = screen.getByRole('button', { name: 'Cinema focus' });
    expect(chat).toHaveAttribute('aria-expanded', 'true');
    expect(chat).toHaveAttribute('aria-controls', 'room-chat');
    expect(focus).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(chat);
    fireEvent.click(focus);
    expect(onChat).toHaveBeenCalledOnce();
    expect(onTheater).toHaveBeenCalledOnce();
    rerender(
      <RoomViewControls chatVisible={false} theater onChat={onChat} onTheater={onTheater} />,
    );
    expect(screen.getByRole('button', { name: 'Show chat' })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
    expect(focus).toHaveAttribute('aria-pressed', 'true');
  });
});
