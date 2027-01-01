import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import Hls from 'hls.js';
import { createRef, type ComponentProps } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AdaptiveCinemaPlayer } from './adaptive-cinema-player';
import type { CinemaPlayer } from './cinema-player';

vi.mock('./cinema-player', () => ({
  CinemaPlayer: ({ video, src }: ComponentProps<typeof CinemaPlayer>) => (
    <video ref={video} src={src} data-film-src={src} />
  ),
}));

function props(host = true) {
  return {
    roomPath: '/api/party/rooms/room-id',
    version: 3,
    video: createRef<HTMLVideoElement>(),
    src: '/api/party/rooms/room-id/video?v=3',
    title: 'Film',
    host,
    playing: false,
    disabled: false,
    blocked: false,
    connected: true,
    volume: 1,
    muted: false,
    canNext: false,
    onControl: vi.fn(),
    onUnlock: vi.fn(),
    onSync: vi.fn(),
    onVolume: vi.fn(),
    onNext: vi.fn(),
    onError: vi.fn(),
    onPrepared: vi.fn(),
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('AdaptiveCinemaPlayer', () => {
  it('requests preparation for the current version without a shared playback command', async () => {
    const player = props();
    const snapshot = { revision: 3 };
    const fetchMock = vi.fn(async () => Response.json(snapshot));
    vi.stubGlobal('fetch', fetchMock);
    render(<AdaptiveCinemaPlayer {...player} hlsStatus="idle" />);
    fireEvent.click(screen.getByRole('button', { name: 'Prepare adaptive video' }));
    await waitFor(() => expect(player.onPrepared).toHaveBeenCalledWith(snapshot));
    expect(fetchMock).toHaveBeenCalledWith(
      `${player.roomPath}/hls`,
      expect.objectContaining({ method: 'POST', body: JSON.stringify({ version: 3 }) }),
    );
    expect(player.onControl).not.toHaveBeenCalled();
  });

  it('does not expose preparation to ordinary participants', () => {
    render(<AdaptiveCinemaPlayer {...props(false)} hlsStatus="idle" />);
    expect(screen.queryByRole('button', { name: 'Prepare adaptive video' })).toBeNull();
  });

  it('falls back to the original film when native HLS fails', () => {
    vi.spyOn(Hls, 'isSupported').mockReturnValue(false);
    vi.spyOn(HTMLMediaElement.prototype, 'canPlayType').mockReturnValue('probably');
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => undefined);
    const player = props(false);
    const { container } = render(<AdaptiveCinemaPlayer {...player} hlsStatus="ready" />);
    const video = container.querySelector('video')!;
    fireEvent.click(screen.getByRole('button', { name: 'Use adaptive video' }));
    expect(video.getAttribute('src')).toBe(`${player.roomPath}/hls/3/master.m3u8`);
    expect(video.getAttribute('data-film-src')).toBe(player.src);
    fireEvent.error(video);
    expect(screen.getByRole('alert')).toHaveTextContent('Playing the original film');
    expect(video.getAttribute('src')).toBe(player.src);
    expect(player.onControl).not.toHaveBeenCalled();
  });
});
