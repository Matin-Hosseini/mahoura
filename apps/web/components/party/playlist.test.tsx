import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { Playlist } from './playlist';

function setup(host: boolean) {
  const onAction = vi.fn();
  const onAutoNext = vi.fn();
  render(
    <Playlist
      queue={[
        { id: 'one', name: 'first.mp4', type: 'video/mp4', size: 100, uploaded: 100 },
        { id: 'two', name: 'second.mkv', type: 'video/x-matroska', size: 100, uploaded: 50 },
      ]}
      host={host}
      connected
      busy={false}
      uploading={false}
      queueUploading=""
      canSelect
      autoNext
      onAutoNext={onAutoNext}
      onAdd={vi.fn()}
      onAction={onAction}
    />,
  );
  return { onAction, onAutoNext };
}

describe('Playlist', () => {
  it('allows the host to load ready films, reorder and remove queued items', () => {
    const { onAction, onAutoNext } = setup(true);
    expect(screen.getByRole('button', { name: 'Load second.mkv' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Move first.mp4 up' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Load first.mp4' }));
    expect(onAction).toHaveBeenLastCalledWith('select', 'one');
    fireEvent.click(screen.getByRole('button', { name: 'Move second.mkv up' }));
    expect(onAction).toHaveBeenLastCalledWith('move', 'two', -1);
    fireEvent.click(screen.getByRole('button', { name: 'Remove second.mkv' }));
    expect(onAction).toHaveBeenLastCalledWith('remove', 'two');
    fireEvent.click(
      screen.getByRole('checkbox', { name: 'Automatically load the next ready film' }),
    );
    expect(onAutoNext).toHaveBeenCalledWith(false);
  });

  it('lets the guest select a ready film without editing the queue', () => {
    const { onAction } = setup(false);
    expect(screen.getByText('first.mp4')).toBeInTheDocument();
    expect(
      screen.getByRole('progressbar', { name: 'Upload progress: second.mkv' }),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Load first.mp4' }));
    expect(onAction).toHaveBeenCalledWith('select', 'one');
    expect(screen.getByRole('button', { name: 'Load second.mkv' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Remove first.mp4' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Move first.mp4 down' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Add films to playlist')).not.toBeInTheDocument();
  });
});
