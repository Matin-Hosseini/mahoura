import { PartyTyping, TYPING_TTL_MS } from './party.typing';

describe('Party typing presence', () => {
  const notify = jest.fn();
  const typing = new PartyTyping(notify);

  beforeEach(() => {
    jest.useFakeTimers();
    notify.mockClear();
  });

  afterEach(() => {
    typing.clear();
    jest.useRealTimers();
  });

  it('tracks multiple participants independently and expires after the latest heartbeat', () => {
    typing.set('room', 'owner-id', 'host', true);
    typing.set('room', 'guest-id', 'guest', true);
    expect(typing.snapshot('room')).toEqual({
      host: true,
      guest: true,
      participants: ['owner-id', 'guest-id'],
    });
    jest.advanceTimersByTime(2000);
    typing.set('room', 'owner-id', 'host', true);
    expect(notify).toHaveBeenCalledTimes(2);
    jest.advanceTimersByTime(TYPING_TTL_MS - 1);
    expect(typing.snapshot('room').participants).toContain('owner-id');
    expect(typing.snapshot('room').participants).not.toContain('guest-id');
    jest.advanceTimersByTime(1);
    expect(typing.snapshot('room').participants).toEqual([]);
    expect(notify).toHaveBeenCalledTimes(4);
  });

  it('clears only the given participant and isolates rooms', () => {
    typing.set('a', 'owner-a', 'host', true);
    typing.set('a', 'guest-a', 'guest', true);
    typing.set('b', 'guest-b', 'guest', true);
    typing.set('a', 'guest-a', 'guest', false);
    expect(typing.snapshot('a')).toEqual({
      host: true,
      guest: false,
      participants: ['owner-a'],
    });
    expect(typing.snapshot('b').participants).toEqual(['guest-b']);
    typing.delete('a');
    expect(typing.snapshot('a')).toEqual({ host: false, guest: false, participants: [] });
  });
});
