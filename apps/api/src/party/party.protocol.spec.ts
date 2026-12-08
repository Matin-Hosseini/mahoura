import {
  digest,
  integer,
  inviteFor,
  playback,
  roomCapacity,
  requiredVideoVersion,
  text,
  token,
  validId,
  validToken,
} from './party.protocol';

describe('Party protocol', () => {
  it('creates distinct, URL-safe capabilities and domain-separated invitations', () => {
    const host = token();
    const invite = inviteFor(host);
    expect(validToken(host)).toBe(true);
    expect(validToken(invite)).toBe(true);
    expect(invite).not.toBe(host);
    expect(inviteFor(host)).toBe(invite);
    expect(digest(host)).not.toBe(digest(invite));
    expect(token()).not.toBe(host);
    expect(validToken('../secret')).toBe(false);
    expect(validId('../secret')).toBe(false);
  });

  it('bounds room capacity to a supported participant count', () => {
    expect(roomCapacity(undefined)).toBe(8);
    expect(roomCapacity(2)).toBe(2);
    expect(roomCapacity(8)).toBe(8);
    for (const value of [1, 9, 2.5, '8', null]) expect(() => roomCapacity(value)).toThrow();
  });

  it('rejects invalid positions and playback commands', () => {
    expect(playback(12.5, true)).toEqual({ position: 12.5, playing: true });
    for (const value of [-1, Infinity, NaN, '3', 86401])
      expect(() => playback(value, true)).toThrow();
    expect(() => playback(0, 'true')).toThrow();
  });
  it('bounds untrusted text and offsets', () => {
    expect(text(' hello ', 5)).toBe('hello');
    expect(() => text(' ', 5)).toThrow();
    expect(() => text('abcdef', 5)).toThrow();
    expect(() => integer(1.5, 0, 10)).toThrow();
    expect(() => integer(-1, 0, 10)).toThrow();
    expect(integer(10, 0, 10)).toBe(10);
  });
  it('requires a safe, bounded video version for versioned media requests', () => {
    expect(requiredVideoVersion('0')).toBe(0);
    expect(requiredVideoVersion('2147483647')).toBe(2_147_483_647);
    for (const value of [undefined, null, '', '-1', '1.5', '1x', '2147483648', '9007199254740992'])
      expect(() => requiredVideoVersion(value)).toThrow('video version is required');
  });
});
