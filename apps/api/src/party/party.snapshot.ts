import type { Snapshot, PartyEvent } from '../../../../packages/party-contracts';
import type { PartyDatabase } from './party.database';
import type { PartyAccess } from './party.access';
import type { PartyEvents } from './party.events';
import { waitingParticipants } from './party.buffering';
import { digest, inviteFor, participantRole as legacyRole } from './party.protocol';
import {
  MKV,
  videoReady,
  mediaPermissions,
  type EventRow,
  type QueueFilm,
  type Participant,
  type MediaRow,
  type ModerationRow,
} from './party.models';

function serializeEvent(event: EventRow): PartyEvent {
  return { ...event, created_at: event.created_at.toISOString() };
}

// Read model: all snapshot data comes from one repeatable-read transaction.
export class PartySnapshotReader {
  constructor(
    private readonly db: PartyDatabase,
    private readonly access: PartyAccess,
    private readonly events: PartyEvents,
    private readonly groupCallEnabled: () => boolean,
  ) {}

  async read(id: string, secret: unknown): Promise<Snapshot> {
    await this.db.ready();
    return this.db.readOnlyTransaction<Snapshot>(async (client) => {
      // A repeatable-read snapshot keeps the room and related rows consistent
      // without taking a write-blocking row lock for every SSE refresh.
      const room = await this.access.room(client, id);
      const member = await this.access.member(client, room, secret);
      const role = legacyRole(member.role);
      const chat = await client.query<EventRow>(
        `SELECT id, role, content, created_at, participant_id, participant_name
         FROM party_events WHERE room_id=$1 AND kind='chat' ORDER BY id DESC LIMIT 100`,
        [id],
      );
      const recent = await client.query<EventRow>(
        `SELECT id, role, content, created_at, participant_id, participant_name
         FROM party_events WHERE room_id=$1 AND kind='reaction'
           AND created_at > clock_timestamp() - interval '5 seconds'
         ORDER BY id DESC LIMIT 20`,
        [id],
      );
      const queue = await client.query<QueueFilm>(
        'SELECT * FROM party_queue WHERE room_id=$1 ORDER BY ordinal',
        [id],
      );
      const participants = await client.query<
        Pick<Participant, 'id' | 'name' | 'role' | 'joined_at'> & MediaRow
      >(
        `SELECT id,name,role,joined_at,allow_microphone,allow_camera,allow_screen_share
         FROM party_participants
         WHERE room_id=$1 AND status='active' ORDER BY joined_at,id`,
        [id],
      );
      const invites =
        member.role === 'owner' || member.role === 'moderator'
          ? await client.query<{
              id: string;
              role: 'moderator' | 'participant';
              max_uses: number;
              uses: number;
              expires_at: Date;
              revoked_at: Date | null;
            }>(
              `SELECT id,role,max_uses,uses,expires_at,revoked_at
               FROM party_invites WHERE room_id=$1 ORDER BY created_at DESC LIMIT 20`,
              [id],
            )
          : { rows: [] };
      const initialInvite = inviteFor(secret as string);
      const availableInvite =
        member.role === 'owner'
          ? await client.query(
              `SELECT 1 FROM party_invites
               WHERE room_id=$1 AND token_hash=$2 AND revoked_at IS NULL
                 AND expires_at > clock_timestamp() AND uses < max_uses LIMIT 1`,
              [id, digest(initialInvite)],
            )
          : { rowCount: 0 };
      const now = await client.query<{ now: Date }>('SELECT clock_timestamp() AS now');
      const isManager = member.role === 'owner' || member.role === 'moderator';
      const moderationLog = isManager
        ? await client.query<ModerationRow>(
            `SELECT id,actor_name,target_name,action,created_at FROM party_moderation_log
             WHERE room_id=$1 ORDER BY id DESC LIMIT 20`,
            [id],
          )
        : { rows: [] };
      return {
        id,
        role,
        participantId: member.id,
        participantRole: member.role,
        permissions: {
          manageMedia: isManager,
          manageParticipants: isManager,
          createInvites: isManager,
          closeRoom: member.role === 'owner',
          groupCall: this.groupCallEnabled(),
        },
        roomLocked: room.room_locked,
        moderationLog: moderationLog.rows.map((event) => ({
          id: event.id,
          actorName: event.actor_name,
          targetName: event.target_name,
          action: event.action,
          createdAt: event.created_at.toISOString(),
        })),
        participants: participants.rows.map((participant) => ({
          id: participant.id,
          name: participant.name,
          role: participant.role,
          joinedAt: participant.joined_at.toISOString(),
          mediaPermissions: mediaPermissions(participant),
        })),
        maxParticipants: room.max_participants,
        invites: invites.rows.map((invite) => ({
          id: invite.id,
          role: invite.role,
          maxUses: invite.max_uses,
          uses: invite.uses,
          expiresAt: invite.expires_at.toISOString(),
          revoked: !!invite.revoked_at,
        })),
        hostName: room.host_name,
        guestName: room.guest_name,
        revision: room.revision,
        videoVersion: room.video_version,
        autoNext: room.auto_next,
        expiresAt: room.expires_at.toISOString(),
        serverNow: now.rows[0].now.getTime(),
        invite: availableInvite.rowCount ? initialInvite : undefined,
        video: room.video_name
          ? {
              name: room.video_name,
              version: room.video_version,
              completed: room.video_completed,
              duration: room.video_duration,
              size: Number(room.video_size),
              uploaded: Number(room.uploaded),
              ready: videoReady(room),
              processing:
                room.video_type === MKV &&
                room.video_size === room.uploaded &&
                room.video_conversion === null,
              failed: room.video_conversion === 'failed',
              hlsStatus:
                room.hls_version === room.video_version ? (room.hls_status ?? 'idle') : 'idle',
            }
          : null,
        queue: queue.rows.map((film) => ({
          id: film.id,
          name: film.name,
          type: film.type,
          size: Number(film.size),
          uploaded: Number(film.uploaded),
        })),
        playback: {
          playing: room.playing,
          buffering: waitingParticipants(room, now.rows[0].now.getTime()),
          position: room.position,
          changedAt: room.changed_at.getTime(),
          revision: room.playback_revision,
        },
        chat: chat.rows.reverse().map(serializeEvent),
        reactions: recent.rows.reverse().map(serializeEvent),
        typing: this.events.typing.snapshot(id),
      };
    });
  }
}
