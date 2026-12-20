import { createRef } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CinemaPlayer } from './cinema-player';

beforeEach(() => {
  window.localStorage.setItem('mahoura:ambient-light', 'on');
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
});
afterEach(() => {
  vi.restoreAllMocks();
  window.localStorage.removeItem('mahoura:ambient-light');
  sessionStorage.removeItem('mahoura:cinema-bookmark:/video?v=1');
});

function setup(host = true, playing = false, blocked = false) {
  const video = createRef<HTMLVideoElement>();
  const onControl = vi.fn();
  const onVolume = vi.fn();
  const onUnlock = vi.fn();
  const onNext = vi.fn();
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
      canNext
      onControl={onControl}
      onVolume={onVolume}
      onUnlock={onUnlock}
      onNext={onNext}
      onSync={vi.fn()}
      onError={vi.fn()}
    />,
  );
  const element = video.current;
  if (!element) throw new Error('Video element was not mounted.');
  Object.defineProperty(element, 'duration', { configurable: true, value: 120 });
  element.currentTime = 20;
  fireEvent.loadedMetadata(element);
  return { onControl, onVolume, onUnlock, onNext, element };
}

describe('CinemaPlayer', () => {
  it('sends host playback, seek and skip commands to the room', () => {
    const { onControl, onNext } = setup();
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

  it('retries a failed media request locally without changing room playback', () => {
    const { element, onControl } = setup(false, true);
    const load = vi.spyOn(element, 'load').mockImplementation(() => undefined);
    Object.defineProperty(element, 'error', { value: { MEDIA_ERR_NETWORK: 2, code: 2 } });
    fireEvent.error(element);
    fireEvent.click(screen.getByRole('button', { name: 'Retry video' }));
    expect(load).toHaveBeenCalledOnce();
    fireEvent.loadedMetadata(element);
    expect(screen.queryByRole('button', { name: 'Retry video' })).not.toBeInTheDocument();
    expect(onControl).not.toHaveBeenCalled();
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
  it('changes skip interval locally and restores focus after closing settings', () => {
    const { onControl } = setup(false);
    const settings = screen.getByRole('button', { name: 'Player settings' });
    fireEvent.click(settings);
    fireEvent.change(screen.getByLabelText('Skip interval'), { target: { value: '30' } });
    expect(onControl).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Close player settings' }));
    expect(settings).toHaveFocus();
    fireEvent.click(screen.getByRole('button', { name: 'Forward 30 seconds' }));
    expect(onControl).toHaveBeenLastCalledWith(false, 50);
  });

  it('loads, delays and hides a local subtitle without sending playback commands', async () => {
    const { onControl, element } = setup(false);
    fireEvent.click(screen.getByRole('button', { name: 'Subtitles' }));
    const text = '1\n00:00:19,000 --> 00:00:21,000\nسلام MaHoura';
    const file = new File([text], 'persian.srt');
    Object.defineProperty(file, 'arrayBuffer', {
      value: async () => new TextEncoder().encode(text).buffer,
    });
    fireEvent.change(screen.getByLabelText('Choose subtitle file (.srt, .vtt)'), {
      target: { files: [file] },
    });
    await screen.findByText('persian.srt');
    fireEvent.click(screen.getByRole('button', { name: 'Show subtitles later' }));
    fireEvent.click(screen.getByRole('button', { name: 'Close player settings' }));
    expect(screen.getByText('سلام MaHoura')).toBeVisible();
    element.currentTime = 21;
    fireEvent.seeked(element);
    expect(screen.getByText('سلام MaHoura')).toBeVisible();
    element.currentTime = 21.5;
    fireEvent.seeked(element);
    expect(screen.queryByText('سلام MaHoura')).not.toBeInTheDocument();
    element.currentTime = 20;
    fireEvent.seeked(element);
    fireEvent.click(screen.getByRole('button', { name: 'Subtitles' }));
    expect(screen.queryByText('سلام MaHoura')).not.toBeInTheDocument();
    expect(onControl).not.toHaveBeenCalled();
  });

  it('keeps video fit, volume shortcuts and elapsed time local', () => {
    const { element, onControl, onVolume } = setup(false);
    const player = screen.getByRole('region', { name: 'Video player: Test film' });
    fireEvent.keyDown(player, { key: 'ArrowUp' });
    expect(onVolume).toHaveBeenLastCalledWith(0.8, false);
    fireEvent.click(screen.getByRole('button', { name: 'Show remaining time' }));
    expect(screen.getByRole('button', { name: 'Show elapsed time' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Player settings' }));
    fireEvent.change(screen.getByLabelText('Video fit'), { target: { value: 'cover' } });
    expect(element).toHaveAttribute('data-fit', 'cover');
    fireEvent.click(screen.getByRole('button', { name: 'Close player settings' }));
    expect(onControl).not.toHaveBeenCalled();
    fireEvent.keyDown(player, { key: '5' });
    expect(onControl).toHaveBeenLastCalledWith(false, 60);
  });

  it('switches native movie audio without changing shared playback or local volume', () => {
    const { element, onControl, onVolume } = setup();
    const first = { label: 'Original audio', language: 'en', enabled: true };
    const second = { label: 'Persian dub', language: 'fa', enabled: false };
    const tracks = Object.assign(new EventTarget(), { length: 2, 0: first, 1: second });
    Object.defineProperty(element, 'audioTracks', { configurable: true, value: tracks });
    fireEvent.loadedMetadata(element);
    fireEvent.click(screen.getByRole('button', { name: 'Player settings' }));
    fireEvent.change(screen.getByLabelText('Audio track'), { target: { value: '1' } });
    expect(first.enabled).toBe(false);
    expect(second.enabled).toBe(true);
    expect(element.volume).toBe(0.75);
    expect(onControl).not.toHaveBeenCalled();
    expect(onVolume).not.toHaveBeenCalled();
  });

  it('loads two subtitle tracks and preserves a separate delay for each', async () => {
    const { onControl } = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Player settings' }));
    function addSubtitle(name: string, text: string) {
      const file = new File([text], name);
      Object.defineProperty(file, 'arrayBuffer', {
        value: async () => new TextEncoder().encode(text).buffer,
      });
      fireEvent.change(screen.getByLabelText('Choose subtitle file (.srt, .vtt)'), {
        target: { files: [file] },
      });
    }
    addSubtitle('first.srt', '1\n00:00:19,000 --> 00:00:21,000\nFirst');
    await screen.findByText('first.srt');
    fireEvent.click(screen.getByRole('button', { name: 'Show subtitles later' }));

    addSubtitle('second.srt', '1\n00:00:19,000 --> 00:00:21,000\nSecond');
    const selector = await screen.findByLabelText('Subtitle track');
    expect(screen.getByLabelText('Fine delay (seconds)')).toHaveValue(0);
    fireEvent.change(selector, { target: { value: '1' } });
    expect(screen.getByLabelText('Fine delay (seconds)')).toHaveValue(0.5);
    fireEvent.change(selector, { target: { value: '2' } });
    expect(screen.getByLabelText('Fine delay (seconds)')).toHaveValue(0);
    fireEvent.click(screen.getByRole('button', { name: 'Close player settings' }));
    expect(screen.getByText('Second')).toBeVisible();
    expect(onControl).not.toHaveBeenCalled();
  });

  it('saves a local bookmark and seeks the room only when explicitly requested', () => {
    const { onControl, element } = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Player settings' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save current position' }));
    expect(screen.getByText('Saved at 0:20')).toBeInTheDocument();
    expect(onControl).not.toHaveBeenCalled();
    element.currentTime = 80;
    fireEvent.click(screen.getByRole('button', { name: 'Seek room to saved position' }));
    expect(onControl).toHaveBeenLastCalledWith(false, 20);
  });

  it('requests native Picture-in-Picture without issuing a room command', async () => {
    const { element, onControl } = setup();
    const enabled = Object.getOwnPropertyDescriptor(document, 'pictureInPictureEnabled');
    const exit = Object.getOwnPropertyDescriptor(document, 'exitPictureInPicture');
    try {
      Object.defineProperty(document, 'pictureInPictureEnabled', {
        configurable: true,
        value: true,
      });
      Object.defineProperty(document, 'exitPictureInPicture', {
        configurable: true,
        value: vi.fn(),
      });
      const request = vi.fn(async () => undefined);
      Object.defineProperty(element, 'requestPictureInPicture', {
        configurable: true,
        value: request,
      });
      fireEvent.loadedMetadata(element);
      fireEvent.click(screen.getByRole('button', { name: 'Picture-in-Picture' }));
      await waitFor(() => expect(request).toHaveBeenCalledOnce());
      expect(onControl).not.toHaveBeenCalled();
    } finally {
      if (enabled) Object.defineProperty(document, 'pictureInPictureEnabled', enabled);
      else Reflect.deleteProperty(document, 'pictureInPictureEnabled');
      if (exit) Object.defineProperty(document, 'exitPictureInPicture', exit);
      else Reflect.deleteProperty(document, 'exitPictureInPicture');
    }
  });
});
