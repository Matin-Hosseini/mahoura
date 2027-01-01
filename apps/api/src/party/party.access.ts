import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import type { PoolClient } from 'pg';
import type { Participant, Room } from './party.models';
import { digest, validId, validToken } from './party.protocol';

// Shared room-first authorization and membership invariants.
export class PartyAccess {
  async room(client: PoolClient, id: string, lock = false): Promise<Room> {
    if (!validId(id)) throw new NotFoundException('Room not found.');
    const { rows } = await client.query<Room>(
      `SELECT * FROM party_rooms WHERE id = $1 AND expires_at > clock_timestamp()${lock ? ' FOR UPDATE' : ''}`,
      [id],
    );
    if (!rows[0]) throw new NotFoundException('Room not found or expired.');
    return rows[0];
  }

  async member(
    client: PoolClient,
    room: Room,
    secret: unknown,
    lock = false,
  ): Promise<Participant> {
    if (!validToken(secret)) throw new UnauthorizedException('A room session is required.');
    const { rows } = await client.query<Participant>(
      `SELECT * FROM party_participants
       WHERE room_id=$1 AND token_hash=$2 AND status='active'${lock ? ' FOR UPDATE' : ''}`,
      [room.id, digest(secret)],
    );
    if (!rows[0]) throw new UnauthorizedException('Your room membership is no longer active.');
    return rows[0];
  }

  requireManager(member: Participant) {
    if (member.role !== 'owner' && member.role !== 'moderator')
      throw new ForbiddenException('Only the room owner or a moderator can do this.');
  }

  requireOwner(member: Participant) {
    if (member.role !== 'owner') throw new ForbiddenException('Only the room owner can do this.');
  }

  async syncMembership(client: PoolClient, roomId: string) {
    const { rows } = await client.query<{ token_hash: string; name: string }>(
      `SELECT token_hash,name FROM party_participants
       WHERE room_id=$1 AND status='active' AND role <> 'owner'
       ORDER BY joined_at,id LIMIT 1`,
      [roomId],
    );
    // A departed participant must not keep the remaining viewers waiting.
    await client.query(
      `WITH active AS (
         SELECT ARRAY(SELECT id FROM party_participants
           WHERE room_id=$1 AND status='active' AND id=ANY(r.buffering_ids)) AS ids
         FROM party_rooms r WHERE r.id=$1 AND cardinality(r.buffering_ids)>0
       )
       UPDATE party_rooms SET buffering_ids=active.ids,
         changed_at=CASE WHEN cardinality(active.ids)=0 THEN LEAST(changed_at,clock_timestamp())
                         ELSE changed_at END
       FROM active WHERE id=$1`,
      [roomId],
    );
    await client.query('UPDATE party_rooms SET guest_session_hash=$2,guest_name=$3 WHERE id=$1', [
      roomId,
      rows[0]?.token_hash ?? null,
      rows[0]?.name ?? null,
    ]);
  }

  checkVersion(room: Room, version: number) {
    if (version !== room.video_version)
      throw new ConflictException('The film has changed. Refresh and try again.');
  }
}
