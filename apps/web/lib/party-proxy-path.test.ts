import { describe, expect, it } from 'vitest';
import { isAllowedPartyProxyPath } from './party-proxy-path';

const roomId = '550e8400-e29b-41d4-a716-446655440000';
const inviteId = '7d444840-9dc0-4b2e-ae3b-3f2a5c6d7e8f';
const participantId = '9f1c2b3a-4d5e-4f60-8a7b-1234567890ab';

describe('party API proxy allowlist', () => {
  it('allows the room collection and room snapshot', () => {
    expect(isAllowedPartyProxyPath('rooms')).toBe(true);
    expect(isAllowedPartyProxyPath(`rooms/${roomId}`)).toBe(true);
  });

  it('preserves the existing party endpoints', () => {
    for (const endpoint of [
      'join',
      'events',
      'clock',
      'video',
      'playback',
      'playback/buffering',
      'playback/auto-next',
      'chat',
      'reaction',
      'typing',
      'call/token',
      'queue',
      'queue/select',
      'queue/move',
      `queue/${inviteId}`,
    ]) {
      expect(isAllowedPartyProxyPath(`rooms/${roomId}/${endpoint}`)).toBe(true);
    }
  });

  it('allows the phase 2 presence, leave, invitation and participant routes', () => {
    for (const endpoint of [
      'presence',
      'leave',
      'invites',
      `invites/${inviteId}`,
      `participants/${participantId}`,
      `participants/${participantId}/role`,
      `participants/${participantId}/media`,
      'moderation/lock',
    ]) {
      expect(isAllowedPartyProxyPath(`rooms/${roomId}/${endpoint}`)).toBe(true);
    }
  });

  it('rejects malformed identifiers, unknown routes and extra path segments', () => {
    for (const path of [
      '',
      'users',
      'rooms/not-a-uuid',
      `rooms/${roomId}/admin`,
      `rooms/${roomId}/call`,
      `rooms/${roomId}/invites/not-a-uuid`,
      `rooms/${roomId}/participants/${participantId}/role/extra`,
      `rooms/${roomId}/participants/${participantId}/media/extra`,
      `rooms/${roomId}/moderation/lock/extra`,
      `rooms/${roomId}/queue/${inviteId}/extra`,
      `rooms/${roomId}/presence/extra`,
      `rooms/${roomId}/playback/buffering/extra`,
    ]) {
      expect(isAllowedPartyProxyPath(path)).toBe(false);
    }
  });
});
