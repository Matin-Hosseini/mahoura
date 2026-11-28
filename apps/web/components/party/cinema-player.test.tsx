import { createRef } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { CinemaPlayer } from './cinema-player';

function setup(host = true) {
  const video = createRef<HTMLVideoElement>();
  const onControl = vi.fn();
  const onVolume = vi.fn();
  const onUnlock = vi.fn();
  const onNext = vi.fn();
  const onTheater = vi.fn();
  render(
    <CinemaPlayer
      video={video}
      src="/video?v=1"
      title="Test film"
      host={host}
      playing={false}
      disabled={false}
      blocked={false}
      volume={0.75}
      muted={false}
      theater={false}
      canNext
      onControl={onControl}
      onVolume={onVolume}
      onUnlock={onUnlock}
      onNext={onNext}
      onTheater={onTheater}
      onSync={vi.fn()}
      onError={vi.fn()}
    />,
  );
  const element = video.current;
  if (!element) throw new Error('Video element was not mounted.');
  Object.defineProperty(element, 'duration', { configurable: true, value: 120 });
  element.currentTime = 20;
  fireEvent.loadedMetadata(element);
  return { onControl, onVolume, onUnlock, onNext, onTheater };
}

describe('CinemaPlayer', () => {
  it('sends host playback, seek and skip commands to the room', () => {
    const { onControl, onNext, onTheater } = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Play' }));
    expect(onControl).toHaveBeenLastCalledWith(true, undefined);
    fireEvent.click(screen.getByRole('button', { name: 'Forward 10 seconds' }));
    expect(onControl).toHaveBeenLastCalledWith(false, 30);
    const seek = screen.getByRole('slider', { name: 'Seek position' });
    fireEvent.keyDown(seek, { key: 'ArrowRight' });
    fireEvent.change(seek, { target: { value: '55' } });
    expect(onControl).toHaveBeenCalledTimes(2);
    fireEvent.keyUp(seek, { key: 'ArrowRight' });
    expect(onControl).toHaveBeenLastCalledWith(false, 55);
    fireEvent.click(screen.getByRole('button', { name: 'Next film' }));
    expect(onNext).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'Theater mode' }));
    expect(onTheater).toHaveBeenCalledOnce();
  });

  it('keeps guest volume local and does not expose host playback commands', () => {
    const { onControl, onVolume, onUnlock } = setup(false);
    expect(screen.queryByRole('slider', { name: 'Seek position' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Next film' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Enable playback' }));
    expect(onUnlock).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'Mute' }));
    expect(onVolume).toHaveBeenCalledWith(0.75, true);
    fireEvent.keyDown(screen.getByRole('region', { name: 'Video player: Test film' }), {
      key: 'ArrowRight',
    });
    expect(onControl).not.toHaveBeenCalled();
  });
});
