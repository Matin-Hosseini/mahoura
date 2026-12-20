import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { mediaPermissionChange, requireModerationTarget } from './party.moderation';

describe('party moderation policy', () => {
  const owner = { id: 'owner', role: 'owner' } as const;
  const moderator = { id: 'mod', role: 'moderator' } as const;
  const peer = { id: 'peer', role: 'moderator' } as const;
  const guest = { id: 'guest', role: 'participant' } as const;

  it('only accepts explicit media source and boolean permission', () => {
    expect(mediaPermissionChange({ source: 'microphone', allowed: false })).toEqual({
      source: 'microphone',
      allowed: false,
    });
    expect(() => mediaPermissionChange({ source: 'camera', allowed: 'false' })).toThrow(
      BadRequestException,
    );
    expect(() => mediaPermissionChange({ source: '__proto__', allowed: true })).toThrow(
      BadRequestException,
    );
    expect(() => mediaPermissionChange({ allowed: true })).toThrow(BadRequestException);
  });

  it('enforces the owner and moderator hierarchy and prevents self moderation', () => {
    expect(() => requireModerationTarget(owner, moderator)).not.toThrow();
    expect(() => requireModerationTarget(moderator, guest)).not.toThrow();
    expect(() => requireModerationTarget(guest, moderator)).toThrow(ForbiddenException);
    expect(() => requireModerationTarget(moderator, peer)).toThrow(ForbiddenException);
    expect(() => requireModerationTarget(moderator, owner)).toThrow(ForbiddenException);
    expect(() => requireModerationTarget(owner, owner)).toThrow(ForbiddenException);
  });
});
