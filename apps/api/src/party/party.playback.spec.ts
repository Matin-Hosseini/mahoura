import { parseMediaDuration, playbackDue, timelinePosition } from './party.playback';

describe('server playback timeline', () => {
  it('accepts only positive finite bounded media durations', () => {
    expect(parseMediaDuration('12.345\n')).toBe(12.345);
    for (const value of ['', 'N/A', 'Infinity', '-1', '86401']) {
      expect(parseMediaDuration(value)).toBeNull();
    }
  });

  it('does not complete during a scheduled start or a buffering hold', () => {
    const room = {
      playing: true,
      position: 9,
      changed_at: new Date(5000),
      video_duration: 10,
    };
    expect(timelinePosition(room, 4000)).toBe(9);
    expect(playbackDue(room, 4000)).toBe(false);
    expect(playbackDue(room, 5999)).toBe(false);
    expect(playbackDue(room, 6000)).toBe(true);
  });

  it('does not complete a paused or unknown-duration movie', () => {
    const room = { position: 9, changed_at: new Date(1000), video_duration: 10 };
    expect(playbackDue({ ...room, playing: false }, 5000)).toBe(false);
    expect(playbackDue({ ...room, playing: true, video_duration: null }, 5000)).toBe(false);
  });
});
