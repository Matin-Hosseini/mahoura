import { afterEach, describe, expect, it, vi } from 'vitest';
import { observeBuffering, playbackPlan } from './playback-sync';

const running = { playing: true, position: 9, changedAt: 1000, revision: 1 };
const player = { duration: 100, currentTime: 10, readyState: 4, seeking: false };

describe('local playback alignment', () => {
  it('gradually corrects drift in either direction and returns to normal speed', () => {
    const plan = (currentTime: number) =>
      playbackPlan(running, 2000, { ...player, currentTime }, false);
    expect(plan(9.6)).toMatchObject({ rate: 1.04, seek: false });
    expect(plan(10.4)).toMatchObject({ rate: 0.96, seek: false });
    expect(plan(10.05)).toMatchObject({ rate: 1, seek: false });
    expect(plan(4)).toMatchObject({ rate: 1, seek: true, target: 10 });
  });

  it('does not chase a moving target during a stall, but aligns after reconnect or a command', () => {
    const stalled = { ...player, readyState: 2 };
    expect(playbackPlan(running, 9000, stalled, false).seek).toBe(false);
    expect(playbackPlan(running, 9000, stalled, true)).toMatchObject({ seek: true, target: 17 });
    expect(playbackPlan({ ...running, playing: false }, 9000, player, false)).toMatchObject({
      play: false,
      seek: true,
      rate: 1,
      target: 9,
    });
  });

  it('waits for a scheduled start without buffering participants', () => {
    const scheduled = { ...running, changedAt: 3000 };
    expect(playbackPlan(scheduled, 2900, player, false)).toMatchObject({
      play: false,
      target: 9,
    });
    expect(playbackPlan(scheduled, 3100, player, false)).toMatchObject({
      play: true,
      target: 9.1,
    });
  });

  it('uses hysteresis and bounds proportional correction', () => {
    expect(
      playbackPlan(running, 2000, { ...player, currentTime: 9.86, playbackRate: 1 }, false).rate,
    ).toBe(1);
    expect(
      playbackPlan(running, 2000, { ...player, currentTime: 9.86, playbackRate: 1.04 }, false).rate,
    ).toBe(1.02);
    expect(
      playbackPlan(running, 2000, { ...player, currentTime: 9.96, playbackRate: 1.02 }, false).rate,
    ).toBe(1);
    expect(playbackPlan(running, 2000, { ...player, currentTime: 9 }, false).rate).toBe(1.08);
  });

  it('resumes at the shared deadline even if the release notification never arrives', () => {
    const held = { ...running, buffering: ['viewer'], changedAt: 12000 };
    expect(playbackPlan(held, 10000, player, false)).toMatchObject({ play: false, target: 9 });
    expect(playbackPlan(held, 12000, player, false)).toMatchObject({ play: true, target: 9 });
    expect(playbackPlan(held, 13000, player, false)).toMatchObject({ play: true, target: 10 });
  });
});

describe('buffer reports', () => {
  afterEach(() => vi.useRealTimers());

  function setup(alreadyWaiting = false) {
    vi.useFakeTimers();
    const video = document.createElement('video');
    Object.defineProperties(video, {
      paused: { value: false },
      readyState: { value: alreadyWaiting ? 4 : 2 },
    });
    const report = vi.fn();
    const stop = observeBuffering(video, report, alreadyWaiting);
    return { report, stop, send: (event: string) => video.dispatchEvent(new Event(event)) };
  }

  it('ignores transient stalls, deduplicates events and cancels pending reports on cleanup', () => {
    const { send, report, stop } = setup();
    send('waiting');
    vi.advanceTimersByTime(800);
    send('canplay');
    vi.advanceTimersByTime(1000);
    expect(report).not.toHaveBeenCalled();
    send('waiting');
    vi.advanceTimersByTime(850);
    send('waiting');
    vi.advanceTimersByTime(900);
    send('canplay');
    send('playing');
    send('waiting');
    stop();
    vi.advanceTimersByTime(1000);
    expect(report.mock.calls).toEqual([[true], [false]]);
  });

  it('clears a stale hold on reconnect when the video has already recovered', () => {
    const { report, stop } = setup(true);
    expect(report.mock.calls).toEqual([[false]]);
    stop();
  });
});
