import {
  BadRequestException,
  ConflictException,
  HttpException,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { open } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { PoolClient } from 'pg';
import type { Snapshot } from '../../../../packages/party-contracts';
import type { PartyDatabase } from './party.database';
import type { PartyAccess } from './party.access';
import type { PartyEvents } from './party.events';
import type { PartyMediaAssets } from './party.media-assets';
import type { PartyMediaWorker } from './party.media-worker';
import { MKV, videoReady, type Room, type QueueFilm } from './party.models';
import { probeMediaDuration } from './party.playback';
import { hlsAsset } from './party.hls';
import { CHUNK_BYTES, MAX_VIDEO_BYTES, integer, text, validId } from './party.protocol';

// Owns resumable media uploads, queue edits, publication and media authorization.
export class PartyUploads {
  private readonly logger = new Logger(PartyUploads.name);
  private uploadSweepRunning = false;
  private closing = false;

  constructor(
    private readonly db: PartyDatabase,
    private readonly access: PartyAccess,
    private readonly events: PartyEvents,
    private readonly assets: PartyMediaAssets,
    private readonly worker: PartyMediaWorker,
    private readonly snapshot: (id: string, secret: unknown) => Promise<Snapshot>,
  ) {}

  private async finalizeUpload(id: string, version: number, filmId?: string) {
    const path = filmId ? this.assets.mediaPath(filmId, 0) : this.assets.mediaPath(id, version);
    // An active upload is always addressed by room id + version.
    await this.assets.withAssetLock(this.assets.objects.key(path), async () => {
      const candidate = await this.db.readOnlyTransaction(async (client) => {
        const { rows } = await client.query<Room>(
          'SELECT * FROM party_rooms WHERE id=$1 AND expires_at > clock_timestamp()',
          [id],
        );
        const room = rows[0];
        if (!room) return undefined;
        if (!filmId) {
          if (room.video_version !== version || !room.upload_pending || room.active_media_id)
            return undefined;
          return room.video_type ?? 'application/octet-stream';
        }
        const { rows: films } = await client.query<QueueFilm>(
          'SELECT * FROM party_queue WHERE room_id=$1 AND id=$2 AND upload_pending',
          [id, filmId],
        );
        return films[0]?.type;
      });
      if (!candidate) return;
      // Probe the local staged file before it is removed, not while holding a room lock.
      const duration = candidate === MKV ? null : await probeMediaDuration(path, candidate);
      const durationChecked = candidate !== MKV;
      await this.assets.objects.publish(path, candidate);
      const committed = await this.db.transaction(async (client) => {
        const { rows } = await client.query<Room>(
          'SELECT * FROM party_rooms WHERE id=$1 AND expires_at > clock_timestamp() FOR UPDATE',
          [id],
        );
        const room = rows[0];
        if (!room) return false;
        if (filmId) {
          const result = await client.query(
            `UPDATE party_queue SET uploaded=size, upload_pending=false,
             duration=$3, duration_checked=$4 WHERE room_id=$1 AND id=$2 AND upload_pending`,
            [id, filmId, duration, durationChecked],
          );
          if (!result.rowCount) return false;
        } else {
          if (room.video_version !== version || !room.upload_pending || room.active_media_id)
            return false;
          await client.query(
            `UPDATE party_rooms SET uploaded=video_size, upload_pending=false,
             video_duration=$2, duration_checked=$3 WHERE id=$1`,
            [id, duration, durationChecked],
          );
        }
        await client.query('UPDATE party_rooms SET revision=revision+1 WHERE id=$1', [id]);
        return true;
      });
      if (committed) {
        await this.assets.clearUploadStaging(path);
        if (!filmId && candidate === MKV) this.worker.prepareMkv(id);
        this.events.notify(id);
      } else {
        await this.db.transaction((client) => this.assets.queueObjectDelete(client, path));
      }
    });
  }

  async recoverUploads() {
    if (this.closing || this.uploadSweepRunning || !this.assets.objects.enabled) return;
    this.uploadSweepRunning = true;
    try {
      await this.db.ready();
      const pending = await this.db.readOnlyTransaction(async (client) => {
        const { rows } = await client.query<{
          id: string;
          version: number;
          film_id: string | null;
        }>(
          `SELECT id, video_version AS version, NULL::uuid AS film_id
           FROM party_rooms WHERE upload_pending AND expires_at > clock_timestamp()
           UNION ALL
           SELECT q.room_id, r.video_version, q.id FROM party_queue q
           JOIN party_rooms r ON r.id=q.room_id
           WHERE q.upload_pending AND r.expires_at > clock_timestamp()
           LIMIT 12`,
        );
        return rows;
      });
      for (const job of pending) {
        if (this.closing) break;
        try {
          await this.finalizeUpload(job.id, job.version, job.film_id ?? undefined);
        } catch {
          this.logger.warn('Pending media publication will be retried');
        }
      }
    } catch {
      this.logger.warn('Pending media recovery failed');
    } finally {
      this.uploadSweepRunning = false;
    }
  }

  async requestHls(id: string, secret: unknown, body: Record<string, unknown>) {
    const version = integer(body.version, 0, 2147483647);
    await this.db.ready();
    await this.db.transaction(async (client) => {
      const room = await this.access.room(client, id, true);
      this.access.requireManager(await this.access.member(client, room, secret));
      this.access.checkVersion(room, version);
      if (!videoReady(room)) throw new ConflictException('Video is not ready.');
      if (
        room.hls_version === version &&
        (room.hls_status === 'ready' ||
          room.hls_status === 'queued' ||
          room.hls_status === 'processing')
      )
        return;
      await client.query(
        "UPDATE party_rooms SET hls_status='queued', hls_version=$2, revision=revision+1 WHERE id=$1",
        [id, version],
      );
    });
    this.events.notify(id);
    this.worker.prepareHls();
    return this.snapshot(id, secret);
  }

  async hlsMedia(id: string, secret: unknown, version: number, asset: string) {
    await this.db.ready();
    const authorize = () =>
      this.db.readOnlyTransaction(async (client) => {
        const room = await this.access.room(client, id);
        await this.access.member(client, room, secret);
        this.access.checkVersion(room, version);
        const type = hlsAsset(asset);
        if (!type || room.hls_version !== version || room.hls_status !== 'ready')
          throw new NotFoundException('Adaptive video is not ready.');
        return type;
      });
    const type = await authorize();
    const folder = this.assets.hlsPath(id, version);
    return this.assets.objects.asset(resolve(folder, asset), type, (publish) =>
      this.assets.withAssetLock(this.assets.objects.key(folder) + '/', async () => {
        await authorize();
        await publish();
      }),
    );
  }

  private async checkCapacity(client: PoolClient, size: number, type: string, replacing?: string) {
    const sum = await client.query<{ total: string }>(
      `SELECT (SELECT coalesce(sum(video_size + CASE WHEN video_type=$1 THEN $2::bigint ELSE 0 END),0)
        FROM party_rooms WHERE ($3::uuid IS NULL OR id <> $3)) +
        (SELECT coalesce(sum(size + CASE WHEN type=$1 THEN $2::bigint ELSE 0 END),0)
        FROM party_queue) AS total`,
      [MKV, MAX_VIDEO_BYTES, replacing ?? null],
    );
    if (Number(sum.rows[0]?.total) + size + (type === MKV ? MAX_VIDEO_BYTES : 0) > 15 * 1024 ** 3)
      throw new HttpException('Media storage capacity reached.', 507);
  }

  private async writeChunk(path: string, type: string | null, current: number, bytes: Buffer) {
    if (current === 0) {
      const valid =
        type === 'video/mp4'
          ? bytes.subarray(4, 8).toString('ascii') === 'ftyp'
          : bytes.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]));
      if (!valid)
        throw new BadRequestException('The video container does not match the selected format.');
    }
    const file = await open(path, current === 0 ? 'w+' : 'r+', 0o600);
    try {
      const info = await file.stat();
      if (info.size < current) throw new ServiceUnavailableException('Stored video is incomplete.');
      await file.truncate(current);
      let written = 0;
      while (written < bytes.length) {
        const result = await file.write(bytes, written, bytes.length - written, current + written);
        if (!result.bytesWritten) throw new Error('Media write failed.');
        written += result.bytesWritten;
      }
      await file.sync();
    } finally {
      await file.close();
    }
  }

  async enqueue(id: string, secret: unknown, body: Record<string, unknown>) {
    const name = text(body.name, 200);
    const size = integer(body.size, 1, MAX_VIDEO_BYTES);
    const type = body.type;
    const fingerprint = body.fingerprint;
    if (typeof fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(fingerprint))
      throw new BadRequestException('Invalid video fingerprint.');
    if (type !== 'video/mp4' && type !== 'video/webm' && type !== MKV)
      throw new BadRequestException('Use an MP4, WebM or MKV video.');
    await this.db.ready();
    const film = await this.db.transaction(async (client) => {
      await client.query('SELECT pg_advisory_xact_lock(820032)');
      const room = await this.access.room(client, id, true);
      this.access.requireManager(await this.access.member(client, room, secret));
      const queue = await client.query<QueueFilm>(
        'SELECT * FROM party_queue WHERE room_id=$1 ORDER BY ordinal',
        [id],
      );
      const existing = queue.rows.find(
        (item) =>
          item.name === name &&
          item.type === type &&
          item.fingerprint === fingerprint &&
          Number(item.size) === size,
      );
      if (existing) return existing;
      if (queue.rows.length >= 20) throw new ConflictException('The playlist is full.');
      await this.checkCapacity(client, size, type);
      const { rows } = await client.query<QueueFilm>(
        'INSERT INTO party_queue(id,room_id,name,type,fingerprint,size) VALUES($1,$2,$3,$4,$5,$6) RETURNING *',
        [randomUUID(), id, name, type, fingerprint, size],
      );
      await client.query('UPDATE party_rooms SET revision=revision+1 WHERE id=$1', [id]);
      return rows[0];
    });
    this.events.notify(id);
    return { id: film.id, uploaded: Number(film.uploaded) };
  }

  async uploadQueued(id: string, secret: unknown, filmId: string, offset: number, bytes: Buffer) {
    if (!validId(filmId)) throw new NotFoundException('Film not found.');
    integer(offset, 0, MAX_VIDEO_BYTES);
    if (!bytes.length || bytes.length > CHUNK_BYTES)
      throw new BadRequestException('Invalid chunk length.');
    await this.db.ready();
    const result = await this.db.transaction(async (client) => {
      const room = await this.access.room(client, id, true);
      this.access.requireManager(await this.access.member(client, room, secret));
      const { rows } = await client.query<QueueFilm>(
        'SELECT * FROM party_queue WHERE room_id=$1 AND id=$2',
        [id, filmId],
      );
      const film = rows[0];
      if (!film) throw new NotFoundException('Film not found.');
      const current = Number(film.uploaded);
      if (offset !== current || current + bytes.length > Number(film.size))
        throw new ConflictException('Upload offset changed. Select the same file to resume.');
      const path = this.assets.mediaPath(filmId, 0);
      const next = current + bytes.length;
      const complete = next === Number(film.size);
      if (film.upload_pending) {
        if (!complete) throw new ConflictException('The final upload chunk is being published.');
        return { uploaded: next, pending: true };
      }
      await this.writeChunk(path, film.type, current, bytes);
      const pending = complete && this.assets.objects.enabled;
      await client.query('UPDATE party_queue SET uploaded=$2, upload_pending=$3 WHERE id=$1', [
        filmId,
        pending ? current : next,
        pending,
      ]);
      await client.query('UPDATE party_rooms SET revision=revision+1 WHERE id=$1', [id]);
      return { uploaded: next, pending };
    });
    if (result.pending) await this.finalizeUpload(id, 0, filmId);
    this.events.notify(id);
    return { uploaded: result.uploaded };
  }

  async removeQueued(id: string, secret: unknown, filmId: string) {
    if (!validId(filmId)) throw new NotFoundException('Film not found.');
    await this.db.ready();
    await this.db.transaction(async (client) => {
      await client.query('SELECT pg_advisory_xact_lock(820032)');
      const room = await this.access.room(client, id, true);
      this.access.requireManager(await this.access.member(client, room, secret));
      const result = await client.query('DELETE FROM party_queue WHERE room_id=$1 AND id=$2', [
        id,
        filmId,
      ]);
      if (!result.rowCount) throw new NotFoundException('Film not found.');
      await this.assets.queueObjectDelete(client, this.assets.mediaPath(filmId, 0));
      await client.query('UPDATE party_rooms SET revision=revision+1 WHERE id=$1', [id]);
    });
    void this.assets.drainObjectDeletes();
    this.events.notify(id);
    return this.snapshot(id, secret);
  }

  async moveQueued(id: string, secret: unknown, body: Record<string, unknown>) {
    const filmId = body.id;
    if (typeof filmId !== 'string' || !validId(filmId))
      throw new NotFoundException('Film not found.');
    const direction = body.direction;
    if (direction !== -1 && direction !== 1)
      throw new BadRequestException('Invalid playlist direction.');
    await this.db.ready();
    await this.db.transaction(async (client) => {
      const room = await this.access.room(client, id, true);
      this.access.requireManager(await this.access.member(client, room, secret));
      const { rows } = await client.query<QueueFilm>(
        'SELECT * FROM party_queue WHERE room_id=$1 ORDER BY ordinal',
        [id],
      );
      const index = rows.findIndex((film) => film.id === filmId);
      if (index < 0) throw new NotFoundException('Film not found.');
      const neighbor = rows[index + direction];
      if (!neighbor) return;
      await client.query(
        'UPDATE party_queue SET ordinal=CASE WHEN id=$2 THEN $3::bigint ELSE $4::bigint END WHERE room_id=$1 AND id IN ($2,$5)',
        [id, filmId, neighbor.ordinal, rows[index].ordinal, neighbor.id],
      );
      await client.query('UPDATE party_rooms SET revision=revision+1 WHERE id=$1', [id]);
    });
    this.events.notify(id);
    return this.snapshot(id, secret);
  }

  async reserve(id: string, secret: unknown, body: Record<string, unknown>) {
    const name = text(body.name, 200);
    const size = integer(body.size, 1, MAX_VIDEO_BYTES);
    const type = body.type;
    const fingerprint = body.fingerprint;
    if (typeof fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(fingerprint))
      throw new BadRequestException('Invalid video fingerprint.');
    if (type !== 'video/mp4' && type !== 'video/webm' && type !== MKV)
      throw new BadRequestException('Use an MP4, WebM or MKV video.');
    await this.db.ready();
    await this.db.transaction(async (client) => {
      await client.query('SELECT pg_advisory_xact_lock(820032)');
      const room = await this.access.room(client, id, true);
      this.access.requireManager(await this.access.member(client, room, secret));
      if (room.video_name) {
        if (
          room.video_name === name &&
          Number(room.video_size) === size &&
          room.video_type === type &&
          room.video_fingerprint === fingerprint &&
          !room.video_completed &&
          room.video_conversion !== 'failed'
        )
          return;
        if (!room.video_completed && room.video_conversion !== 'failed')
          throw new ConflictException('Finish the current film before choosing the next one.');
      }
      await this.checkCapacity(client, size, type, id);
      await client.query(
        `UPDATE party_rooms
         SET video_name=$2, video_size=$3, video_type=$4, video_fingerprint=$5,
             uploaded=0, upload_pending=false, video_conversion=NULL, video_completed=false, active_media_id=NULL,
             video_duration=NULL, duration_checked=false, hls_status=NULL, hls_version=NULL,
             video_version=video_version+1, playing=false, position=0,
             buffering_ids='{}', buffer_again_at=NULL, changed_at=clock_timestamp(), revision=revision+1,
             playback_revision=playback_revision+1
         WHERE id=$1`,
        [id, name, size, type, fingerprint],
      );
      if (room.video_name)
        await this.assets.queueMediaDelete(client, id, room.video_version, room.active_media_id);
    });
    void this.assets.drainObjectDeletes();
    this.events.notify(id);
    return this.snapshot(id, secret);
  }

  async cancelUpload(id: string, secret: unknown, version: number) {
    await this.db.ready();
    await this.db.transaction(async (client) => {
      await client.query('SELECT pg_advisory_xact_lock(820032)');
      const room = await this.access.room(client, id, true);
      this.access.requireManager(await this.access.member(client, room, secret));
      this.access.checkVersion(room, version);
      if (!room.video_name || videoReady(room) || room.video_size === room.uploaded)
        throw new ConflictException('There is no incomplete active upload to cancel.');
      await this.assets.queueMediaDelete(client, id, version, room.active_media_id);
      await client.query(
        `UPDATE party_rooms SET active_media_id=NULL, video_name=NULL, video_type=NULL,
         video_fingerprint=NULL, video_size=0, uploaded=0, upload_pending=false,
         video_conversion=NULL, video_completed=false, hls_status=NULL, hls_version=NULL,
         video_duration=NULL, duration_checked=false,
         video_version=video_version+1, playing=false, position=0, buffering_ids='{}',
         buffer_again_at=NULL, changed_at=clock_timestamp(), revision=revision+1,
         playback_revision=playback_revision+1 WHERE id=$1`,
        [id],
      );
    });
    void this.assets.drainObjectDeletes();
    this.events.notify(id);
    return this.snapshot(id, secret);
  }

  async upload(id: string, secret: unknown, offset: number, bytes: Buffer, version: number) {
    integer(offset, 0, MAX_VIDEO_BYTES);
    if (!bytes.length || bytes.length > CHUNK_BYTES)
      throw new BadRequestException('Invalid chunk length.');
    await this.db.ready();
    const result = await this.db.transaction(async (client) => {
      const room = await this.access.room(client, id, true);
      this.access.requireManager(await this.access.member(client, room, secret));
      this.access.checkVersion(room, version);
      const current = Number(room.uploaded);
      if (
        !room.video_name ||
        offset !== current ||
        current + bytes.length > Number(room.video_size)
      )
        throw new ConflictException('Upload offset changed. Refresh and retry the same file.');
      const path = this.assets.activePath(room);
      const next = current + bytes.length;
      const complete = next === Number(room.video_size);
      if (room.upload_pending) {
        if (!complete) throw new ConflictException('The final upload chunk is being published.');
        return { uploaded: next, pending: true, convert: false };
      }
      await this.writeChunk(path, room.video_type, current, bytes);
      const pending = complete && this.assets.objects.enabled;
      await client.query(
        'UPDATE party_rooms SET uploaded=$2, upload_pending=$3, revision=revision+1 WHERE id=$1',
        [id, pending ? current : next, pending],
      );
      return { uploaded: next, pending, convert: !pending && room.video_type === MKV && complete };
    });
    if (result.pending) await this.finalizeUpload(id, version);
    else if (result.convert) this.worker.prepareMkv(id);
    this.events.notify(id);
    return { uploaded: result.uploaded };
  }

  async media(id: string, secret: unknown, version: number) {
    await this.db.ready();
    const authorize = () =>
      this.db.readOnlyTransaction(async (client) => {
        const room = await this.access.room(client, id);
        await this.access.member(client, room, secret);
        this.access.checkVersion(room, version);
        if (!room.video_type || !videoReady(room))
          throw new NotFoundException('Video is not ready.');
        return room.video_type === MKV
          ? { path: this.assets.convertedPath(id, room.video_version), type: 'video/mp4' }
          : { path: this.assets.activePath(room), type: room.video_type };
      });
    const asset = await authorize();
    return this.assets.objects.asset(asset.path, asset.type, (publish) =>
      this.assets.withAssetLock(this.assets.objects.key(asset.path), async () => {
        await authorize();
        await publish();
      }),
    );
  }

  stopRecovery() {
    this.closing = true;
  }
}
