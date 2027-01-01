import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { Snapshot } from '../../../../packages/party-contracts';
import type { PartyDatabase } from './party.database';
import type { PartyAccess } from './party.access';
import type { PartyEvents } from './party.events';
import type { PartySfuService } from './party.sfu';
import { mediaPermissions, type Participant } from './party.models';
import {
  defaultMediaPermissions,
  mediaPermissionChange,
  requireModerationTarget,
} from './party.moderation';
import { digest, integer, token, validId } from './party.protocol';

// Owns invitations, participant lifecycle and moderation rules.
export class PartyParticipants {
  constructor(
    private readonly db: PartyDatabase,
    private readonly access: PartyAccess,
    private readonly events: PartyEvents,
    private readonly sfu: PartySfuService,
    private readonly snapshot: (id: string, secret: unknown) => Promise<Snapshot>,
  ) {}

  async createInvite(id: string, secret: unknown, body: Record<string, unknown>) {
    const maxUses = integer(body.maxUses ?? 1, 1, 7);
    const expiresInMinutes = integer(body.expiresInMinutes ?? 1440, 5, 10080);
    const role = body.role ?? 'participant';
    if (role !== 'participant' && role !== 'moderator')
      throw new BadRequestException('Invalid invitation role.');
    await this.db.ready();
    const inviteToken = token();
    const result = await this.db.transaction(async (client) => {
      const room = await this.access.room(client, id, true);
      const member = await this.access.member(client, room, secret, true);
      this.access.requireManager(member);
      if (role === 'moderator') this.access.requireOwner(member);
      await client.query(
        `UPDATE party_participants SET status='left',left_at=clock_timestamp()
         WHERE room_id=$1 AND status='active' AND role <> 'owner'
           AND last_seen_at < clock_timestamp() - interval '5 minutes'`,
        [id],
      );
      await this.access.syncMembership(client, id);
      const active = await client.query<{ total: string }>(
        `SELECT count(*) AS total FROM party_participants
         WHERE room_id=$1 AND status='active'`,
        [id],
      );
      const remaining = room.max_participants - Number(active.rows[0]?.total);
      if (remaining < 1) throw new ConflictException('This room is already full.');
      const activeInvites = await client.query<{ total: string }>(
        `SELECT count(*) AS total FROM party_invites
         WHERE room_id=$1 AND revoked_at IS NULL AND expires_at > clock_timestamp()
           AND uses < max_uses`,
        [id],
      );
      if (Number(activeInvites.rows[0]?.total) >= 20)
        throw new ConflictException(
          'This room already has the maximum number of active invitations.',
        );
      const boundedUses = Math.min(maxUses, remaining);
      const inviteId = randomUUID();
      const created = await client.query<{ expires_at: Date }>(
        `INSERT INTO party_invites(id,room_id,token_hash,role,max_uses,expires_at,created_by)
         VALUES($1,$2,$3,$4,$5,LEAST(clock_timestamp() + $6::integer * interval '1 minute',$7::timestamptz),$8)
         RETURNING expires_at`,
        [
          inviteId,
          id,
          digest(inviteToken),
          role,
          boundedUses,
          expiresInMinutes,
          room.expires_at,
          member.id,
        ],
      );
      await client.query('UPDATE party_rooms SET revision=revision+1 WHERE id=$1', [id]);
      return {
        id: inviteId,
        role,
        maxUses: boundedUses,
        expiresAt: created.rows[0].expires_at.toISOString(),
      };
    });
    this.events.notify(id);
    // The raw invitation is returned once and is never persisted.
    return { ...result, invite: inviteToken };
  }

  async revokeInvite(id: string, secret: unknown, inviteId: string) {
    if (!validId(inviteId)) throw new NotFoundException('Invitation not found.');
    await this.db.ready();
    await this.db.transaction(async (client) => {
      const room = await this.access.room(client, id, true);
      const member = await this.access.member(client, room, secret, true);
      this.access.requireManager(member);
      const result = await client.query(
        `UPDATE party_invites SET revoked_at=clock_timestamp()
         WHERE room_id=$1 AND id=$2 AND revoked_at IS NULL`,
        [id, inviteId],
      );
      if (!result.rowCount) throw new NotFoundException('Invitation not found.');
      await client.query('UPDATE party_rooms SET revision=revision+1 WHERE id=$1', [id]);
    });
    this.events.notify(id);
    return { ok: true };
  }

  private async recordModeration(
    client: PoolClient,
    roomId: string,
    actor: Participant,
    action: string,
    target?: Participant,
  ) {
    await client.query(
      `INSERT INTO party_moderation_log(room_id,actor_id,actor_name,target_id,target_name,action)
       VALUES($1,$2,$3,$4,$5,$6)`,
      [roomId, actor.id, actor.name, target?.id ?? null, target?.name ?? null, action],
    );
    await client.query(
      `DELETE FROM party_moderation_log WHERE room_id=$1 AND id NOT IN
       (SELECT id FROM party_moderation_log WHERE room_id=$1 ORDER BY id DESC LIMIT 100)`,
      [roomId],
    );
  }

  async setRoomLocked(id: string, secret: unknown, locked: unknown) {
    if (typeof locked !== 'boolean') throw new BadRequestException('Invalid room lock state.');
    await this.db.ready();
    await this.db.transaction(async (client) => {
      const room = await this.access.room(client, id, true);
      const actor = await this.access.member(client, room, secret, true);
      this.access.requireManager(actor);
      if (room.room_locked === locked) return;
      await client.query('UPDATE party_rooms SET room_locked=$2,revision=revision+1 WHERE id=$1', [
        id,
        locked,
      ]);
      await this.recordModeration(client, id, actor, locked ? 'Room locked' : 'Room unlocked');
    });
    this.events.notify(id);
    return this.snapshot(id, secret);
  }

  async setMediaPermission(
    id: string,
    secret: unknown,
    participantId: string,
    body: Record<string, unknown>,
  ) {
    if (!validId(participantId)) throw new NotFoundException('Participant not found.');
    const { source, allowed } = mediaPermissionChange(body);
    await this.db.ready();
    await this.db.transaction(async (client) => {
      const room = await this.access.room(client, id, true);
      const actor = await this.access.member(client, room, secret, true);
      this.access.requireManager(actor);
      const { rows } = await client.query<Participant>(
        `SELECT * FROM party_participants
         WHERE room_id=$1 AND id=$2 AND status='active' FOR UPDATE`,
        [id, participantId],
      );
      const target = rows[0];
      if (!target) throw new NotFoundException('Participant not found.');
      requireModerationTarget(actor, target);
      const previous = mediaPermissions(target);
      const next = { ...previous, [source]: allowed };
      // Always reapply on retries to repair a previous uncertain SFU response.
      await this.sfu.updateMediaPermissions(id, target.id, next);
      if (previous[source] === allowed) return;
      await client.query(
        `UPDATE party_participants SET allow_microphone=$3,allow_camera=$4,allow_screen_share=$5
         WHERE room_id=$1 AND id=$2`,
        [id, participantId, next.microphone, next.camera, next.screenShare],
      );
      await this.recordModeration(
        client,
        id,
        actor,
        `${source}: ${allowed ? 'allowed' : 'blocked'}`,
        target,
      );
      await client.query('UPDATE party_rooms SET revision=revision+1 WHERE id=$1', [id]);
    });
    this.events.notify(id);
    return this.snapshot(id, secret);
  }

  async removeParticipant(id: string, secret: unknown, participantId: string) {
    if (!validId(participantId)) throw new NotFoundException('Participant not found.');
    await this.db.ready();
    await this.db.transaction(async (client) => {
      const room = await this.access.room(client, id, true);
      const actor = await this.access.member(client, room, secret, true);
      this.access.requireManager(actor);
      const targetResult = await client.query<Participant>(
        `SELECT * FROM party_participants
         WHERE room_id=$1 AND id=$2 AND status='active' FOR UPDATE`,
        [id, participantId],
      );
      const target = targetResult.rows[0];
      if (!target) throw new NotFoundException('Participant not found.');
      if (target.role === 'owner')
        throw new ForbiddenException('The room owner cannot be removed. Transfer ownership first.');
      if (actor.role === 'moderator' && target.role === 'moderator')
        throw new ForbiddenException('Moderators cannot remove another moderator.');
      if (actor.id === target.id)
        throw new ConflictException('Use the leave-room action to leave your own room session.');
      if (this.sfu.enabled) await this.sfu.removeParticipant(id, target.id);
      await client.query(
        `UPDATE party_participants SET status='kicked',left_at=clock_timestamp()
         WHERE room_id=$1 AND id=$2`,
        [id, participantId],
      );
      if (target.joined_via_invite_id) {
        await client.query(
          'UPDATE party_invites SET revoked_at=clock_timestamp() WHERE room_id=$1 AND id=$2 AND revoked_at IS NULL',
          [id, target.joined_via_invite_id],
        );
      }
      await client.query(
        'UPDATE party_invites SET revoked_at=clock_timestamp() WHERE room_id=$1 AND created_by=$2 AND revoked_at IS NULL',
        [id, participantId],
      );
      await this.recordModeration(client, id, actor, 'Participant removed', target);
      await this.access.syncMembership(client, id);
      await client.query('UPDATE party_rooms SET revision=revision+1 WHERE id=$1', [id]);
    });
    this.events.typing.remove(id, participantId);
    this.events.notify(id);
    return { ok: true };
  }

  async changeParticipantRole(
    id: string,
    secret: unknown,
    participantId: string,
    requestedRole: unknown,
  ) {
    if (!validId(participantId)) throw new NotFoundException('Participant not found.');
    if (
      requestedRole !== 'owner' &&
      requestedRole !== 'moderator' &&
      requestedRole !== 'participant'
    )
      throw new BadRequestException('Invalid participant role.');
    await this.db.ready();
    await this.db.transaction(async (client) => {
      const room = await this.access.room(client, id, true);
      const actor = await this.access.member(client, room, secret, true);
      this.access.requireOwner(actor);
      const targetResult = await client.query<Participant>(
        `SELECT * FROM party_participants
         WHERE room_id=$1 AND id=$2 AND status='active' FOR UPDATE`,
        [id, participantId],
      );
      const target = targetResult.rows[0];
      if (!target) throw new NotFoundException('Participant not found.');
      if (target.id === actor.id && requestedRole !== 'owner')
        throw new ConflictException('Transfer ownership before changing your own role.');
      if (requestedRole === 'owner' && target.id !== actor.id) {
        // The new owner must not inherit a publishing restriction they cannot change.
        if (Object.values(mediaPermissions(target)).some((allowed) => !allowed)) {
          await this.sfu.updateMediaPermissions(id, target.id, defaultMediaPermissions);
          await client.query(
            `UPDATE party_participants SET allow_microphone=true,allow_camera=true,allow_screen_share=true
             WHERE room_id=$1 AND id=$2`,
            [id, target.id],
          );
        }
        // Demote first to satisfy the partial unique index for active owners.
        await client.query(
          `UPDATE party_participants SET role='moderator' WHERE room_id=$1 AND id=$2`,
          [id, actor.id],
        );
        await client.query(`UPDATE party_rooms SET host_hash=$2,host_name=$3 WHERE id=$1`, [
          id,
          target.token_hash,
          target.name,
        ]);
      }
      await client.query('UPDATE party_participants SET role=$3 WHERE room_id=$1 AND id=$2', [
        id,
        participantId,
        requestedRole,
      ]);
      if (requestedRole === 'participant') {
        await client.query(
          'UPDATE party_invites SET revoked_at=clock_timestamp() WHERE room_id=$1 AND created_by=$2 AND revoked_at IS NULL',
          [id, participantId],
        );
      }
      if (target.role !== requestedRole)
        await this.recordModeration(client, id, actor, `Role changed to ${requestedRole}`, target);
      await this.access.syncMembership(client, id);
      await client.query('UPDATE party_rooms SET revision=revision+1 WHERE id=$1', [id]);
    });
    this.events.notify(id);
    return this.snapshot(id, secret);
  }

  async leave(id: string, secret: unknown) {
    await this.db.ready();
    let memberId = '';
    await this.db.transaction(async (client) => {
      const room = await this.access.room(client, id, true);
      const member = await this.access.member(client, room, secret, true);
      memberId = member.id;
      if (member.role === 'owner')
        throw new ConflictException('Transfer room ownership before leaving.');
      if (this.sfu.enabled) await this.sfu.removeParticipant(id, member.id);
      await client.query(
        `UPDATE party_participants SET status='left',left_at=clock_timestamp()
         WHERE room_id=$1 AND id=$2`,
        [id, member.id],
      );
      await client.query(
        'UPDATE party_invites SET revoked_at=clock_timestamp() WHERE room_id=$1 AND created_by=$2 AND revoked_at IS NULL',
        [id, member.id],
      );
      await this.access.syncMembership(client, id);
      await client.query('UPDATE party_rooms SET revision=revision+1 WHERE id=$1', [id]);
    });
    this.events.typing.remove(id, memberId);
    this.events.notify(id);
    return { ok: true };
  }
}
