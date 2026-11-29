import { afterEach, describe, expect, it, vi } from 'vitest';
import { startAmbientLighting } from './ambient-light';

function setup(reducedMotion = false) {
  vi.useFakeTimers();
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  vi.stubGlobal('matchMedia', () => ({
    matches: reducedMotion,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  const video = document.createElement('video');
  const canvas = document.createElement('canvas');
  let paused = false;
  Object.defineProperties(video, {
    readyState: { value: 2 },
    videoWidth: { value: 640 },
    paused: { get: () => paused },
  });
  const drawImage = vi.fn();
  const clearRect = vi.fn();
  vi.spyOn(canvas, 'getContext').mockReturnValue({
    drawImage,
    clearRect,
  } as unknown as CanvasRenderingContext2D);
  const stop = startAmbientLighting(video, canvas);
  return {
    video,
    canvas,
    drawImage,
    clearRect,
    stop,
    pause() {
      paused = true;
      video.dispatchEvent(new Event('pause'));
    },
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('ambient lighting', () => {
  it('samples a small canvas, stops on pause, refreshes on seek and cleans up', () => {
    const { video, canvas, drawImage, clearRect, stop, pause } = setup();
    try {
      expect([canvas.width, canvas.height]).toEqual([32, 18]);
      expect(drawImage).toHaveBeenLastCalledWith(video, 0, 0, 32, 18);
      vi.advanceTimersByTime(480);
      expect(drawImage).toHaveBeenCalledTimes(4);
      pause();
      const count = drawImage.mock.calls.length;
      vi.advanceTimersByTime(1000);
      expect(drawImage).toHaveBeenCalledTimes(count);
      video.dispatchEvent(new Event('seeked'));
      expect(drawImage).toHaveBeenCalledTimes(count + 1);
      video.dispatchEvent(new Event('emptied'));
      expect(clearRect).toHaveBeenCalled();
    } finally {
      stop?.();
    }
    const count = drawImage.mock.calls.length;
    video.dispatchEvent(new Event('playing'));
    vi.advanceTimersByTime(1000);
    expect(drawImage).toHaveBeenCalledTimes(count);
  });

  it('suspends sampling while hidden and resumes when visible', () => {
    const { drawImage, stop } = setup();
    try {
      vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
      document.dispatchEvent(new Event('visibilitychange'));
      vi.advanceTimersByTime(1000);
      expect(drawImage).toHaveBeenCalledTimes(1);
      vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
      document.dispatchEvent(new Event('visibilitychange'));
      vi.advanceTimersByTime(160);
      expect(drawImage).toHaveBeenCalledTimes(3);
    } finally {
      stop?.();
    }
  });

  it('does not animate continuously when reduced motion is requested', () => {
    const { drawImage, stop } = setup(true);
    try {
      vi.advanceTimersByTime(1000);
      expect(drawImage).toHaveBeenCalledTimes(1);
    } finally {
      stop?.();
    }
  });
});
