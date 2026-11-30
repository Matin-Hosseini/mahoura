import { describe, expect, it } from 'vitest';
import { initialRoomView, roomViewReducer } from './room-view';

describe('local cinema presentation', () => {
  it('toggles chat without activating focus mode', () => {
    const closed = roomViewReducer(initialRoomView, 'toggle-chat');
    expect(closed).toEqual({ chatOpen: false, theater: false });
    expect(roomViewReducer(closed, 'toggle-chat')).toEqual(initialRoomView);
  });

  it('restores the previous chat choice when leaving cinema focus', () => {
    for (const chatOpen of [true, false]) {
      const before = { chatOpen, theater: false };
      const focus = roomViewReducer(before, 'toggle-focus');
      expect(focus).toEqual({ chatOpen, theater: true });
      expect(roomViewReducer(focus, 'toggle-focus')).toEqual(before);
    }
  });

  it('opens chat directly from focus mode', () => {
    const focus = { chatOpen: false, theater: true };
    expect(roomViewReducer(focus, 'toggle-chat')).toEqual(initialRoomView);
    expect(focus).toEqual({ chatOpen: false, theater: true });
  });
});
