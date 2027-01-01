import { BadRequestException, ForbiddenException } from '@nestjs/common';
import type { ParticipantRole } from './party.protocol';
import type { MediaPermissions } from '../../../../packages/party-contracts';
export type { MediaPermissions } from '../../../../packages/party-contracts';
export type MediaSource = keyof MediaPermissions;

export const defaultMediaPermissions: MediaPermissions = {
  microphone: true,
  camera: true,
  screenShare: true,
};

export function mediaPermissionChange(body: Record<string, unknown>): {
  source: MediaSource;
  allowed: boolean;
} {
  const { source, allowed } = body;
  if (
    (source !== 'microphone' && source !== 'camera' && source !== 'screenShare') ||
    typeof allowed !== 'boolean'
  )
    throw new BadRequestException('Invalid media permission.');
  return { source, allowed };
}

export function requireModerationTarget(
  actor: { id: string; role: ParticipantRole },
  target: { id: string; role: ParticipantRole },
) {
  if (
    actor.id === target.id ||
    target.role === 'owner' ||
    actor.role === 'participant' ||
    (actor.role === 'moderator' && target.role === 'moderator')
  )
    throw new ForbiddenException('You cannot moderate this participant.');
}
