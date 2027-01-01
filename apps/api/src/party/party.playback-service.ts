import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import type { PoolClient } from 'pg';
import type { Snapshot } from '../../../../packages/party-contracts';
import type { PartyDatabase } from './party.database';
import type { PartyAccess } from './party.access';
import type { PartyEvents } from './party.events';
import type { PartyMediaAssets } from './party.media-assets';
import { bufferTransition } from './party.buffering';
import { MKV, videoReady, type Room, type QueueFilm } from './party.models';
import { playbackDue, playLeadMs } from './party.playback';
import { integer, playback, validId } from './party.protocol';

// Owns film activation, playback commands, server completion and automatic next.
export class PartyPlaybackService {
  constructor(
    private readonly db: PartyDatabase,
    private readonly access: PartyAccess,
    private readonly events: PartyEvents,
    private readonly assets: PartyMediaAssets,
    private readonly snapshot: (id: string, secret: unknown) => Promise<Snapshot>,
  ) {}

  private async activateQueued(client: PoolClient, room: Room, film: QueueFilm) {
    await client.query(
      `UPDATE party_rooms SET active_media_id=$2, video_name=$3, video_type=$4,
        video_fingerprint=$5, video_size=$6, uploaded=$6, upload_pending=false, video_conversion=NULL,
        video_duration=$7, duration_checked=$8, hls_status=NULL, hls_version=NULL,
        video_completed=false, video_version=video_version+1, playing=false, position=0,
        buffering_ids='{}', buffer_again_at=NULL, changed_at=clock_timestamp(), revision=revision+1,
        playback_revision=playback_revision+1 WHERE id=$1`,
      [
        room.id,
        film.id,
        film.name,
        film.type,
        film.fingerprint,
        film.size,
        film.type === MKV ? null : film.duration,
        film.type !== MKV && film.duration_checked,
      ],
    );
    await client.query('DELETE FROM party_queue WHERE id=$1', [film.id]);
    if (room.video_name)
      await this.assets.queueMediaDelete(client, room.id, room.video_version, room.active_media_id);
  }

  private async finishPlayback(client: PoolClient, room: Room, position: number) {
    if (room.auto_next) {
      const { rows } = await client.query<QueueFilm>(
        'SELECT * FROM party_queue WHERE room_id=$1 ORDER BY ordinal LIMIT 1',
        [room.id],
      );
      const next = rows[0];
      if (next && next.uploaded === next.size && !next.upload_pending) {
        await this.activateQueued(client, room, next);
        return;
      }
    }
    await client.query(
      `UPDATE party_rooms SET playing=false, position=$2, video_completed=true,
       buffering_ids='{}', buffer_again_at=NULL, changed_at=clock_timestamp(),
       revision=revision+1, playback_revision=playback_revision+1 WHERE id=$1`,
      [room.id, position],
    );
  }

  async advanceFinishedRooms() {
    await this.db.ready();
    const changed = await this.db.transaction(async (client) => {
      const { rows } = await client.query<Room>(
        `SELECT * FROM party_rooms
         WHERE playing AND NOT video_completed AND video_duration IS NOT NULL
           AND expires_at > clock_timestamp() AND changed_at <= clock_timestamp()
           AND position + EXTRACT(EPOCH FROM clock_timestamp() - changed_at) >= video_duration
         ORDER BY id FOR UPDATE SKIP LOCKED`,
      );
      if (!rows.length) return [];
      const { rows: times } = await client.query<{ now: Date }>('SELECT clock_timestamp() AS now');
      const ids: string[] = [];
      for (const room of rows) {
        const duration = room.video_duration;
        if (duration === null || !videoReady(room) || !playbackDue(room, times[0].now.getTime()))
          continue;
        await this.finishPlayback(client, room, duration);
        ids.push(room.id);
      }
      return ids;
    });
    for (const id of changed) this.events.notify(id);
    if (changed.length) void this.assets.drainObjectDeletes();
  }

  async clock(id: string, secret: unknown) {
    await this.db.ready();
    return this.db.readOnlyTransaction(async (client) => {
      const received = await client.query<{ now: Date }>('SELECT clock_timestamp() AS now');
      const room = await this.access.room(client, id);
      await this.access.member(client, room, secret);
      const { rows } = await client.query<{ now: Date }>('SELECT clock_timestamp() AS now');
      return {
        serverReceived: received.rows[0].now.getTime(),
        serverNow: rows[0].now.getTime(),
      };
    });
  }

  async setAutoNext(id: string, secret: unknown, value: unknown) {
    if (typeof value !== 'boolean') throw new BadRequestException('Invalid auto-next setting.');
    await this.db.ready();
    await this.db.transaction(async (client) => {
      const room = await this.access.room(client, id, true);
      this.access.requireManager(await this.access.member(client, room, secret));
      if (room.auto_next === value) return;
      await client.query('UPDATE party_rooms SET auto_next=$2, revision=revision+1 WHERE id=$1', [
        id,
        value,
      ]);
    });
    this.events.notify(id);
    return this.snapshot(id, secret);
  }

  async selectQueued(id: string, secret: unknown, body: Record<string, unknown>) {
    const filmId = body.id;
    if (typeof filmId !== 'string' || !validId(filmId))
      throw new NotFoundException('Film not found.');
    const version = integer(body.version, 0, 2_147_483_647);
    if (body.onlyIfCompleted !== undefined && typeof body.onlyIfCompleted !== 'boolean')
      throw new BadRequestException('Invalid automatic selection condition.');
    await this.db.ready();
    await this.db.transaction(async (client) => {
      await client.query('SELECT pg_advisory_xact_lock(820032)');
      const room = await this.access.room(client, id, true);
      await this.access.member(client, room, secret);
      this.access.checkVersion(room, version);
      if (body.onlyIfCompleted === true && !room.video_completed)
        throw new ConflictException('The current film is no longer completed.');
      if (room.video_name && !videoReady(room) && room.video_conversion !== 'failed')
        throw new ConflictException('Wait for the current film to finish uploading or preparing.');
      const { rows } = await client.query<QueueFilm>(
        'SELECT * FROM party_queue WHERE room_id=$1 AND id=$2',
        [id, filmId],
      );
      const film = rows[0];
      if (!film) throw new NotFoundException('Film not found.');
      if (film.size !== film.uploaded) throw new ConflictException('This film is still uploading.');
      await this.activateQueued(client, room, film);
    });
    void this.assets.drainObjectDeletes();
    this.events.notify(id);
    return this.snapshot(id, secret);
  }

  async reportBuffering(id: string, secret: unknown, body: Record<string, unknown>) {
    const version = integer(body.version, 0, 2_147_483_647);
    const revision = integer(body.expectedPlaybackRevision, 0, 2_147_483_647);
    const waiting = body.waiting;
    if (typeof waiting !== 'boolean') throw new BadRequestException('Invalid buffering state.');
    await this.db.ready();
    const changed = await this.db.transaction(async (client) => {
      const room = await this.access.room(client, id, true);
      const member = await this.access.member(client, room, secret, true);
      this.access.checkVersion(room, version);
      if (!videoReady(room) || revision !== room.playback_revision)
        throw new ConflictException('Playback changed while buffering.');
      const time = await client.query<{ now: Date }>('SELECT clock_timestamp() AS now');
      const next = bufferTransition(room, time.rows[0].now.getTime(), member.id, waiting);
      if (!next) return false;
      // Only explicit playback commands advance playback_revision. Simultaneous
      // stalls and user commands for the same film can therefore still arrive.
      await client.query(
        `UPDATE party_rooms SET buffering_ids=$2,position=$3,changed_at=$4,
         buffer_again_at=$5,revision=revision+1 WHERE id=$1`,
        [id, next.ids, next.position, next.anchor, next.againAt],
      );
      return true;
    });
    if (changed) this.events.notify(id);
    return { ok: true };
  }

  async control(id: string, secret: unknown, body: Record<string, unknown>) {
    const state = playback(body.position, body.playing);
    const expectedPlaybackRevision = integer(body.expectedPlaybackRevision, 0, 2_147_483_647);
    const completed = body.completed ?? false;
    const scheduled = body.scheduled ?? false;
    if (
      typeof completed !== 'boolean' ||
      typeof scheduled !== 'boolean' ||
      (completed && state.playing)
    )
      throw new BadRequestException('Invalid video completion state.');
    await this.db.ready();
    await this.db.transaction(async (client) => {
      const room = await this.access.room(client, id, true);
      const member = await this.access.member(client, room, secret);
      this.access.checkVersion(room, integer(body.version, 0, 2_147_483_647));
      if (!videoReady(room)) throw new ConflictException('Video is not ready.');
      if (expectedPlaybackRevision !== room.playback_revision)
        throw new ConflictException('Playback changed elsewhere. Refresh and try again.');
      if (completed) {
        this.access.requireManager(member);
        const { rows } = await client.query<{ now: Date }>('SELECT clock_timestamp() AS now');
        if (room.video_duration !== null && !playbackDue(room, rows[0].now.getTime()))
          throw new ConflictException('The server timeline has not reached the end of the film.');
        await this.finishPlayback(client, room, room.video_duration ?? state.position);
        return;
      }
      const position = Math.min(state.position, room.video_duration ?? state.position);
      const updated = await client.query(
        `UPDATE party_rooms
         SET position=$2, playing=$3,
             video_completed=false,
             buffering_ids='{}', buffer_again_at=NULL,
             changed_at=clock_timestamp() + $4::integer * interval '1 millisecond',
             revision=revision+1, playback_revision=playback_revision+1
         WHERE id=$1 AND playback_revision=$5`,
        [
          id,
          position,
          state.playing,
          state.playing && scheduled ? playLeadMs : 0,
          expectedPlaybackRevision,
        ],
      );
      if (updated.rowCount !== 1)
        throw new ConflictException('Playback changed elsewhere. Refresh and try again.');
    });
    if (completed) void this.assets.drainObjectDeletes();
    this.events.notify(id);
    return this.snapshot(id, secret);
  }
}
