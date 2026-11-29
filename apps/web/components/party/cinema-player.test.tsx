import { createRef } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CinemaPlayer } from './cinema-player';

beforeEach(() => {
  window.localStorage.setItem('mahoura:ambient-light', 'on');
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
});
afterEach(() => {
  vi.restoreAllMocks();
  window.localStorage.removeItem('mahoura:ambient-light');
});

function setup(host = true, playing = false, blocked = false) {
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
      playing={playing}
      disabled={false}
      blocked={blocked}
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

  it('lets the guest play, seek, jump and select the next film', () => {
    const { onControl, onVolume, onNext } = setup(false);
    fireEvent.click(screen.getByRole('button', { name: 'Play' }));
    expect(onControl).toHaveBeenLastCalledWith(true, undefined);
    fireEvent.change(screen.getByRole('slider', { name: 'Seek position' }), {
      target: { value: '55' },
    });
    expect(onControl).toHaveBeenLastCalledWith(false, 55);
    fireEvent.keyDown(screen.getByRole('region', { name: 'Video player: Test film' }), {
      key: 'ArrowRight',
    });
    expect(onControl).toHaveBeenLastCalledWith(false, 30);
    fireEvent.click(screen.getByRole('button', { name: 'Next film' }));
    expect(onNext).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'Mute' }));
    expect(onVolume).toHaveBeenCalledWith(0.75, true);
  });

  it('lets the guest pause shared playback even when local autoplay is blocked', () => {
    const { onControl, onUnlock } = setup(false, true, true);
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
    expect(onControl).toHaveBeenLastCalledWith(false, undefined);
    fireEvent.click(screen.getByRole('button', { name: 'Enable playback / sound' }));
    expect(onUnlock).toHaveBeenCalledOnce();
  });

  it('toggles ambient lighting locally and saves the preference', () => {
    const { onControl } = setup(false);
    const button = screen.getByRole('button', { name: 'Ambient lighting' });
    expect(button).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(button);
    expect(button).toHaveAttribute('aria-pressed', 'false');
    expect(window.localStorage.getItem('mahoura:ambient-light')).toBe('off');
    fireEvent.click(button);
    expect(button).toHaveAttribute('aria-pressed', 'true');
    expect(onControl).not.toHaveBeenCalled();
  });
});
