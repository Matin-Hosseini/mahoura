import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  Injectable,
  Logger,
  OnModuleDestroy,
  UnauthorizedException,
} from '@nestjs/common';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { resolve } from 'node:path';
import { PartySfuService } from './party.sfu';
import { PartyDatabase } from './party.database';
import { PartyAccess } from './party.access';
import { PartyEvents } from './party.events';
import { PartyMediaAssets } from './party.media-assets';
import { PartyMediaWorker } from './party.media-worker';
import { PartySnapshotReader } from './party.snapshot';
import { PartyPlaybackService } from './party.playback-service';
import { PartyParticipants } from './party.participants';
import { PartyUploads } from './party.uploads';
import { mediaPermissions, type Room, type InviteRow } from './party.models';
import {
  ROOM_HOURS,
  digest,
  inviteFor,
  reactions,
  text,
  token,
  validToken,
  participantRole as legacyRole,
  roomCapacity,
} from './party.protocol';

@Injectable()
export class PartyService implements OnModuleDestroy {
  private readonly logger = new Logger(PartyService.name);
  private readonly directory = resolve(process.env.PARTY_MEDIA_DIR ?? '.party-media');
  private readonly db = new PartyDatabase(this.directory);
  private readonly access = new PartyAccess();
  private readonly events = new PartyEvents();
  private readonly assets = new PartyMediaAssets(this.directory, this.db);
  private readonly inlineMediaWorker = process.env.PARTY_MEDIA_WORKER_MODE !== 'external';
  private readonly worker = new PartyMediaWorker(
    this.db,
    this.assets,
    (id) => this.events.notify(id),
    this.inlineMediaWorker,
  );
  private readonly sfu = new PartySfuService();
  private readonly snapshots = new PartySnapshotReader(
    this.db,
    this.access,
    this.events,
    () => this.sfu.enabled,
  );
  private readonly playbackService = new PartyPlaybackService(
    this.db,
    this.access,
    this.events,
    this.assets,
    (id, secret) => this.snapshot(id, secret),
  );
  private readonly participants = new PartyParticipants(
    this.db,
    this.access,
    this.events,
    this.sfu,
    (id, secret) => this.snapshot(id, secret),
  );
  private readonly uploads = new PartyUploads(
    this.db,
    this.access,
    this.events,
    this.assets,
    this.worker,
    (id, secret) => this.snapshot(id, secret),
  );
  private readonly sweep?: ReturnType<typeof setInterval>;
  private readonly uploadSweep?: ReturnType<typeof setInterval>;
  private readonly playbackTimer?: ReturnType<typeof setInterval>;
  private readonly durationTimer?: ReturnType<typeof setInterval>;
  private playbackWork?: Promise<void>;
  private playbackRetryAt = 0;
  private durationWork?: Promise<void>;
  private uploadWork?: Promise<void>;
  private cleanupWork?: Promise<void>;
  private closing = false;
  constructor() {
    if (this.db.pool) {
      this.sweep = setInterval(() => {
        if (this.closing || this.cleanupWork) return;
        this.cleanupWork = this.cleanup()
          .catch(() => this.logger.warn('Party cleanup failed'))
          .finally(() => {
            this.cleanupWork = undefined;
          });
      }, 5 * 60_000);
      this.sweep.unref();
      this.uploadSweep = setInterval(() => {
        if (this.closing || this.uploadWork) return;
        this.uploadWork = this.uploads.recoverUploads().finally(() => {
          this.uploadWork = undefined;
        });
      }, 5000);
      this.uploadSweep.unref();
      this.playbackTimer = setInterval(() => {
        if (this.closing || this.playbackWork || Date.now() < this.playbackRetryAt) return;
        this.playbackWork = this.playbackService
          .advanceFinishedRooms()
          .catch(() => {
            this.playbackRetryAt = Date.now() + 5000;
            this.logger.warn('Playback completion sweep failed');
          })
          .finally(() => {
            this.playbackWork = undefined;
          });
      }, 500);
      this.playbackTimer.unref();
      if (this.inlineMediaWorker) {
        this.durationTimer = setInterval(() => {
          if (this.closing || this.durationWork) return;
          this.durationWork = this.worker
            .recoverDuration()
            .catch(() => this.logger.warn('Media duration probe will be retried'))
            .finally(() => {
              this.durationWork = undefined;
            });
        }, 5000);
        this.durationTimer.unref();
      }
    }
  }

  notify(id: string) {
    this.events.notify(id);
  }

  subscribe(id: string, listener: () => void) {
    return this.events.subscribe(id, listener);
  }

  onShutdown(listener: () => void) {
    return this.events.onShutdown(listener);
  }

  requestHls(id: string, secret: unknown, body: Record<string, unknown>) {
    return this.uploads.requestHls(id, secret, body);
  }

  hlsMedia(id: string, secret: unknown, version: number, asset: string) {
    return this.uploads.hlsMedia(id, secret, version, asset);
  }

  async create(name: unknown, requestedCapacity?: unknown, creationKey?: unknown) {
    const configuredKey = process.env.PARTY_CREATE_KEY;
    if (
      configuredKey &&
      (typeof creationKey !== 'string' ||
        !timingSafeEqual(
          Buffer.from(digest(configuredKey), 'hex'),
          Buffer.from(digest(creationKey), 'hex'),
        ))
    )
      throw new ForbiddenException('Room creation requires an access key.');
    const hostName = text(name, 40);
    const maxParticipants = roomCapacity(requestedCapacity);
    await this.db.ready();
    await this.cleanup();
    const id = randomUUID();
    const hostToken = token();
    const initialInvite = inviteFor(hostToken);
    const ownerId = randomUUID();
    await this.db.transaction(async (client) => {
      await client.query('SELECT pg_advisory_xact_lock(820032)');
      const count = await client.query<{ total: string }>(
        'SELECT count(*) AS total FROM party_rooms',
      );
      if (Number(count.rows[0]?.total) >= 12)
        throw new HttpException('Room capacity reached. Try later.', 429);
      await client.query(
        `INSERT INTO party_rooms
          (id, host_hash, guest_hash, host_name, expires_at, max_participants)
         VALUES ($1,$2,$3,$4,clock_timestamp() + $5 * interval '1 hour',$6)`,
        [id, digest(hostToken), digest(initialInvite), hostName, ROOM_HOURS, maxParticipants],
      );
      const { rows } = await client.query<{ expires_at: Date }>(
        'SELECT expires_at FROM party_rooms WHERE id=$1',
        [id],
      );
      await client.query(
        `INSERT INTO party_participants(id,room_id,token_hash,name,role,status)
         VALUES($1,$2,$3,$4,'owner','active')`,
        [ownerId, id, digest(hostToken), hostName],
      );
      await client.query(
        `INSERT INTO party_invites(id,room_id,token_hash,role,max_uses,expires_at,created_by)
         VALUES($1,$2,$3,'participant',$4,$5,$6)`,
        [randomUUID(), id, digest(initialInvite), maxParticipants - 1, rows[0].expires_at, ownerId],
      );
    });
    return { id, hostToken, maxParticipants };
  }

  async join(id: string, invite: unknown, name: unknown) {
    const participantName = text(name, 40);
    if (!validToken(invite)) throw new UnauthorizedException('Invalid invitation.');
    await this.db.ready();
    const participantToken = token();
    await this.db.transaction(async (client) => {
      const room = await this.access.room(client, id, true);
      const invitation = await client.query<InviteRow>(
        'SELECT * FROM party_invites WHERE room_id=$1 AND token_hash=$2 FOR UPDATE',
        [id, digest(invite)],
      );
      const currentInvite = invitation.rows[0];
      if (!currentInvite || currentInvite.revoked_at || currentInvite.expires_at <= new Date())
        throw new UnauthorizedException('This invitation is invalid or expired.');
      if (room.room_locked)
        throw new ConflictException('This room is locked. Ask a room manager to unlock it.');
      if (currentInvite.uses >= currentInvite.max_uses)
        throw new ConflictException('This invitation has reached its usage limit.');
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
      if (Number(active.rows[0]?.total) >= room.max_participants)
        throw new ConflictException('This room is full.');
      const participantId = randomUUID();
      await client.query(
        `INSERT INTO party_participants
          (id,room_id,token_hash,name,role,status,joined_via_invite_id)
         VALUES($1,$2,$3,$4,$5,'active',$6)`,
        [
          participantId,
          id,
          digest(participantToken),
          participantName,
          currentInvite.role,
          currentInvite.id,
        ],
      );
      await client.query('UPDATE party_invites SET uses=uses+1 WHERE id=$1', [currentInvite.id]);
      // Keep the legacy guest fields pointed at the first active non-owner member.
      await this.access.syncMembership(client, id);
      await client.query('UPDATE party_rooms SET revision=revision+1 WHERE id=$1', [id]);
    });
    this.events.notify(id);
    return participantToken;
  }

  async snapshot(id: string, secret: unknown) {
    const state = await this.snapshots.read(id, secret);
    // Also restarts interrupted preparation after an API restart. SSE polling
    // schedules waiting rooms once the single conversion slot is available.
    if (state.video?.processing) this.worker.prepareMkv(id);
    if (state.video?.hlsStatus === 'queued' || state.video?.hlsStatus === 'processing')
      this.worker.prepareHls();
    return state;
  }

  enqueue(id: string, secret: unknown, body: Record<string, unknown>) {
    return this.uploads.enqueue(id, secret, body);
  }

  uploadQueued(id: string, secret: unknown, filmId: string, offset: number, bytes: Buffer) {
    return this.uploads.uploadQueued(id, secret, filmId, offset, bytes);
  }

  removeQueued(id: string, secret: unknown, filmId: string) {
    return this.uploads.removeQueued(id, secret, filmId);
  }

  moveQueued(id: string, secret: unknown, body: Record<string, unknown>) {
    return this.uploads.moveQueued(id, secret, body);
  }

  clock(id: string, secret: unknown) {
    return this.playbackService.clock(id, secret);
  }

  setAutoNext(id: string, secret: unknown, value: unknown) {
    return this.playbackService.setAutoNext(id, secret, value);
  }

  selectQueued(id: string, secret: unknown, body: Record<string, unknown>) {
    return this.playbackService.selectQueued(id, secret, body);
  }

  reserve(id: string, secret: unknown, body: Record<string, unknown>) {
    return this.uploads.reserve(id, secret, body);
  }

  cancelUpload(id: string, secret: unknown, version: number) {
    return this.uploads.cancelUpload(id, secret, version);
  }

  upload(id: string, secret: unknown, offset: number, bytes: Buffer, version: number) {
    return this.uploads.upload(id, secret, offset, bytes, version);
  }

  media(id: string, secret: unknown, version: number) {
    return this.uploads.media(id, secret, version);
  }

  reportBuffering(id: string, secret: unknown, body: Record<string, unknown>) {
    return this.playbackService.reportBuffering(id, secret, body);
  }

  control(id: string, secret: unknown, body: Record<string, unknown>) {
    return this.playbackService.control(id, secret, body);
  }

  async callToken(id: string, secret: unknown) {
    await this.db.ready();
    // Hold the room and participant row locks until the token is minted. This
    // fences token issuance against a concurrent kick, leave or room close.
    return this.db.transaction(async (client) => {
      const room = await this.access.room(client, id, true);
      const member = await this.access.member(client, room, secret, true);
      const active = await client.query<{ total: string }>(
        `SELECT count(*) AS total FROM party_participants
         WHERE room_id=$1 AND status='active'`,
        [id],
      );
      if (Number(active.rows[0]?.total) > room.max_participants)
        throw new ConflictException('This room is already full.');
      return this.sfu.issueToken(room.id, room.max_participants, {
        id: member.id,
        name: member.name,
        role: member.role,
        mediaPermissions: mediaPermissions(member),
      });
    });
  }

  async setTyping(id: string, secret: unknown, value: unknown) {
    if (typeof value !== 'boolean') throw new BadRequestException('Invalid typing state.');
    await this.db.ready();
    const role = await this.db.transaction(async (client) => {
      const room = await this.access.room(client, id);
      const member = await this.access.member(client, room, secret);
      return { id: member.id, role: legacyRole(member.role) };
    });
    this.events.typing.set(id, role.id, role.role, value);
    this.events.publishTyping(id, role.id, role.role, value);
    return { ok: true };
  }

  async event(id: string, secret: unknown, kind: 'chat' | 'reaction', value: unknown) {
    const content = text(value, kind === 'chat' ? 500 : 10);
    if (kind === 'reaction' && !reactions.some((emoji) => emoji === content))
      throw new BadRequestException('Unknown reaction.');
    await this.db.ready();
    const member = await this.db.transaction(async (client) => {
      const room = await this.access.room(client, id, true);
      const current = await this.access.member(client, room, secret, true);
      const currentRole = legacyRole(current.role);
      const recent = await client.query(
        `SELECT 1 FROM party_events
         WHERE room_id=$1 AND participant_id=$2 AND kind=$3
           AND created_at > clock_timestamp() - interval '500 milliseconds' LIMIT 1`,
        [id, current.id, kind],
      );
      if (recent.rowCount) throw new HttpException('Please slow down.', 429);
      await client.query(
        `INSERT INTO party_events(room_id, role, kind, content, participant_id, participant_name)
         VALUES ($1,$2,$3,$4,$5,$6)`,
        [id, currentRole, kind, content, current.id, current.name],
      );
      await client.query(
        'DELETE FROM party_events WHERE room_id=$1 AND kind=$2 AND id NOT IN (SELECT id FROM party_events WHERE room_id=$1 AND kind=$2 ORDER BY id DESC LIMIT $3)',
        [id, kind, kind === 'chat' ? 100 : 20],
      );
      await client.query('UPDATE party_rooms SET revision=revision+1 WHERE id=$1', [id]);
      return { id: current.id, role: currentRole };
    });
    if (kind === 'chat') {
      this.events.typing.set(id, member.id, member.role, false);
      this.events.publishTyping(id, member.id, member.role, false);
    }
    this.events.notify(id);
    return { ok: true };
  }

  async heartbeat(id: string, secret: unknown) {
    await this.db.ready();
    await this.db.transaction(async (client) => {
      const room = await this.access.room(client, id);
      const member = await this.access.member(client, room, secret);
      const updated = await client.query(
        `UPDATE party_participants SET last_seen_at=clock_timestamp()
         WHERE room_id=$1 AND id=$2 AND status='active'`,
        [id, member.id],
      );
      if (updated.rowCount !== 1)
        throw new UnauthorizedException('Your room membership is no longer active.');
    });
    return { ok: true };
  }

  createInvite(id: string, secret: unknown, body: Record<string, unknown>) {
    return this.participants.createInvite(id, secret, body);
  }

  revokeInvite(id: string, secret: unknown, inviteId: string) {
    return this.participants.revokeInvite(id, secret, inviteId);
  }

  setRoomLocked(id: string, secret: unknown, locked: unknown) {
    return this.participants.setRoomLocked(id, secret, locked);
  }

  setMediaPermission(
    id: string,
    secret: unknown,
    participantId: string,
    body: Record<string, unknown>,
  ) {
    return this.participants.setMediaPermission(id, secret, participantId, body);
  }

  removeParticipant(id: string, secret: unknown, participantId: string) {
    return this.participants.removeParticipant(id, secret, participantId);
  }

  changeParticipantRole(
    id: string,
    secret: unknown,
    participantId: string,
    requestedRole: unknown,
  ) {
    return this.participants.changeParticipantRole(id, secret, participantId, requestedRole);
  }

  leave(id: string, secret: unknown) {
    return this.participants.leave(id, secret);
  }

  private async cleanup() {
    await this.db.ready();
    const ids = await this.db.readOnlyTransaction(async (client) => {
      const { rows } = await client.query<{ id: string }>(
        `SELECT r.id FROM party_rooms r
         WHERE r.expires_at <= clock_timestamp() OR EXISTS (
           SELECT 1 FROM party_participants p WHERE p.room_id=r.id
           AND p.status='active' AND p.role <> 'owner'
           AND p.last_seen_at < clock_timestamp() - interval '5 minutes'
         ) ORDER BY r.id`,
      );
      return rows;
    });
    for (const { id } of ids) {
      try {
        const outcome = await this.db.transaction(async (client) => {
          // All mutation paths acquire the room before participant rows.
          const { rows } = await client.query<Room & { expired: boolean }>(
            'SELECT *, expires_at <= clock_timestamp() AS expired FROM party_rooms WHERE id=$1 FOR UPDATE SKIP LOCKED',
            [id],
          );
          const room = rows[0];
          if (!room) return;
          if (room.expired) {
            if (this.sfu.enabled) await this.sfu.deleteRoom(id);
            await this.worker.stopRoom(id);
            const queue = await client.query<{ id: string }>(
              'SELECT id FROM party_queue WHERE room_id=$1',
              [id],
            );
            for (const film of queue.rows)
              await this.assets.queueObjectDelete(client, this.assets.mediaPath(film.id, 0));
            await this.assets.queueMediaDelete(
              client,
              id,
              room.video_version,
              room.active_media_id,
            );
            await client.query('DELETE FROM party_rooms WHERE id=$1', [id]);
            return 'expired' as const;
          }
          const stale = await client.query<{ id: string }>(
            `SELECT id FROM party_participants WHERE room_id=$1
             AND status='active' AND role <> 'owner'
             AND last_seen_at < clock_timestamp() - interval '5 minutes'
             ORDER BY id FOR UPDATE`,
            [id],
          );
          if (!stale.rows.length) return;
          for (const participant of stale.rows) {
            if (this.sfu.enabled) await this.sfu.removeParticipant(id, participant.id);
            await client.query(
              `UPDATE party_participants SET status='left',left_at=clock_timestamp()
               WHERE room_id=$1 AND id=$2 AND status='active'`,
              [id, participant.id],
            );
          }
          await this.access.syncMembership(client, id);
          await client.query('UPDATE party_rooms SET revision=revision+1 WHERE id=$1', [id]);
          return 'changed' as const;
        });
        if (outcome === 'expired') this.events.typing.delete(id);
        if (outcome) this.events.notify(id);
      } catch {
        this.logger.warn('Room cleanup will be retried');
      }
    }
    await this.assets.drainObjectDeletes();
  }

  async close(id: string, secret: unknown) {
    await this.db.ready();
    await this.db.transaction(async (client) => {
      const room = await this.access.room(client, id, true);
      this.access.requireOwner(await this.access.member(client, room, secret));
      if (this.sfu.enabled) await this.sfu.deleteRoom(id);
      await client.query('UPDATE party_rooms SET expires_at=clock_timestamp() WHERE id=$1', [id]);
    });
    this.events.notify(id);
    await this.cleanup();
    return { ok: true };
  }

  async onModuleDestroy() {
    this.closing = true;
    clearInterval(this.sweep);
    clearInterval(this.uploadSweep);
    clearInterval(this.playbackTimer);
    clearInterval(this.durationTimer);
    this.uploads.stopRecovery();
    await Promise.all([this.playbackWork, this.durationWork, this.uploadWork, this.cleanupWork]);
    await this.worker.destroy();
    await this.events.destroy();
    await this.assets.destroy();
    await this.db.destroy();
  }
}
