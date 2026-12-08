import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { mkdir, open, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { EventEmitter } from 'node:events';
import { Pool, type PoolClient } from 'pg';
import { PARTY_SCHEMA } from './party.schema';
import { startMkvConversion } from './party.media';
import { PartyTyping } from './party.typing';
import { PartyCall, callIceServers } from './party.call';
import {
  CHUNK_BYTES,
  MAX_VIDEO_BYTES,
  ROOM_HOURS,
  digest,
  integer,
  inviteFor,
  playback,
  reactions,
  text,
  token,
  validId,
  validToken,
  type Role,
} from './party.protocol';

type Room = {
  id: string;
  host_hash: string;
  guest_hash: string;
  host_name: string;
  guest_name: string | null;
  guest_session_hash: string | null;
  expires_at: Date;
  revision: number;
  active_media_id: string | null;
  video_name: string | null;
  video_type: string | null;
  video_fingerprint: string | null;
  video_conversion: 'ready' | 'failed' | null;
  video_version: number;
  playback_revision: number;
  video_completed: boolean;
  video_size: string;
  uploaded: string;
  playing: boolean;
  position: number;
  changed_at: Date;
};
type QueueFilm = {
  id: string;
  ordinal: string;
  name: string;
  type: string;
  fingerprint: string;
  size: string;
  uploaded: string;
};
const MKV = 'video/x-matroska';
const videoReady = (room: Room) =>
  !!room.video_name &&
  room.video_size === room.uploaded &&
  (room.video_type !== MKV || room.video_conversion === 'ready');

type EventRow = { id: string; role: Role; content: string; created_at: Date };

@Injectable()
export class PartyService implements OnModuleDestroy {
  private readonly logger = new Logger(PartyService.name);
  private readonly pool?: Pool;
  private schema?: Promise<void>;
  private readonly directory = resolve(process.env.PARTY_MEDIA_DIR ?? '.party-media');
  private readonly signals = new EventEmitter();
  private readonly calls = new PartyCall();
  private readonly typing = new PartyTyping((id) => this.notify(id));
  private readonly sweep?: ReturnType<typeof setInterval>;
  private closing = false;
  private conversion?: {
    id: string;
    stop: () => Promise<boolean>;
    finished: Promise<void>;
  };

  constructor() {
    const { POSTGRES_HOST, POSTGRES_DB, POSTGRES_USER, POSTGRES_PASSWORD } = process.env;
    if (POSTGRES_HOST && POSTGRES_DB && POSTGRES_USER && POSTGRES_PASSWORD) {
      this.pool = new Pool({
        host: POSTGRES_HOST,
        port: Number(process.env.POSTGRES_PORT ?? 5432),
        database: POSTGRES_DB,
        user: POSTGRES_USER,
        password: POSTGRES_PASSWORD,
        max: 10,
        connectionTimeoutMillis: 3000,
        statement_timeout: 10000,
      });
      this.pool.on('error', () => this.logger.warn('Party database connection failed'));
      this.sweep = setInterval(() => {
        void this.cleanup().catch(() => this.logger.warn('Party cleanup failed'));
      }, 5 * 60_000);
      this.sweep.unref();
    }
    this.signals.setMaxListeners(0);
  }

  private async transaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    if (!this.pool) throw new ServiceUnavailableException('Party database is not configured.');
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await work(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  private async readOnlyTransaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    if (!this.pool) throw new ServiceUnavailableException('Party database is not configured.');
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const result = await work(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  private async ready() {
    this.schema ??= this.transaction(async (client) => {
      await client.query('SELECT pg_advisory_xact_lock(820031)');
      await client.query(PARTY_SCHEMA);
      await mkdir(this.directory, { recursive: true, mode: 0o700 });
    }).catch((error: unknown) => {
      this.schema = undefined;
      throw error;
    });
    await this.schema;
  }

  private async room(client: PoolClient, id: string, lock = false): Promise<Room> {
    if (!validId(id)) throw new NotFoundException('Room not found.');
    const { rows } = await client.query<Room>(
      `SELECT * FROM party_rooms WHERE id = $1 AND expires_at > clock_timestamp()${lock ? ' FOR UPDATE' : ''}`,
      [id],
    );
    if (!rows[0]) throw new NotFoundException('Room not found or expired.');
    return rows[0];
  }

  private role(room: Room, secret: unknown): Role {
    if (!validToken(secret)) throw new UnauthorizedException('An invitation is required.');
    const hash = digest(secret);
    if (hash === room.host_hash) return 'host';
    if (hash === room.guest_session_hash && room.guest_name) return 'guest';
    throw new UnauthorizedException('An invitation is required.');
  }

  private host(room: Room, secret: unknown) {
    if (this.role(room, secret) !== 'host')
      throw new ForbiddenException('Only the host can do this.');
  }

  private mediaPath(id: string, version: number) {
    return resolve(this.directory, `${id}${version ? `.${version}` : ''}.video`);
  }
  private convertedPath(id: string, version: number) {
    return resolve(this.directory, `${id}${version ? `.${version}` : ''}.mp4`);
  }

  private activePath(room: Room) {
    return room.active_media_id
      ? this.mediaPath(room.active_media_id, 0)
      : this.mediaPath(room.id, room.video_version);
  }

  private async removeMedia(id: string, version: number, mediaId: string | null = null) {
    await Promise.all([
      rm(mediaId ? this.mediaPath(mediaId, 0) : this.mediaPath(id, version), { force: true }),
      rm(this.convertedPath(id, version), { force: true }),
    ]);
  }

  private checkVersion(room: Room, version: number) {
    if (version !== room.video_version)
      throw new ConflictException('The film has changed. Refresh and try again.');
  }

  private prepareMkv(id: string) {
    if (this.closing || this.conversion) return;
    let version = 0;
    let output = '';
    let job: ReturnType<typeof startMkvConversion> | undefined;
    const finished = this.transaction(async (client) => {
      const { rows } = await client.query<Room>(
        'SELECT * FROM party_rooms WHERE id=$1 AND expires_at > clock_timestamp() FOR UPDATE',
        [id],
      );
      const room = rows[0];
      if (
        this.closing ||
        !room ||
        room.video_type !== MKV ||
        room.video_size !== room.uploaded ||
        room.video_conversion !== null
      )
        return;
      version = room.video_version;
      output = this.convertedPath(id, version);
      job = startMkvConversion(this.activePath(room), output);
      // Attach rejection handling immediately, including while COMMIT is in flight.
      void job.result.catch(() => false);
    })
      .then(async () => {
        if (!job) return;
        const success = await job.result.catch(() => false);
        if (this.closing) return;
        await this.transaction(async (client) => {
          const { rows } = await client.query<Room>(
            'SELECT * FROM party_rooms WHERE id=$1 AND expires_at > clock_timestamp() FOR UPDATE',
            [id],
          );
          if (!rows[0] || rows[0].video_version !== version) return;
          if (!success) await rm(output, { force: true });
          await client.query(
            'UPDATE party_rooms SET video_conversion=$2, revision=revision+1 WHERE id=$1',
            [id, success ? 'ready' : 'failed'],
          );
        });
        if (!success) this.logger.warn(`MKV conversion failed for room ${id}`);
        this.notify(id);
      })
      .catch(async () => {
        await job?.stop();
        this.logger.warn(`Could not save conversion result for room ${id}`);
      })
      .finally(() => {
        this.conversion = undefined;
      });
    this.conversion = { id, stop: () => job?.stop() ?? Promise.resolve(true), finished };
  }

  notify(id: string) {
    this.signals.emit(id);
  }
  subscribe(id: string, listener: () => void) {
    this.signals.on(id, listener);
    return () => {
      this.signals.off(id, listener);
    };
  }

  onShutdown(listener: () => void) {
    this.signals.on('shutdown', listener);
    return () => {
      this.signals.off('shutdown', listener);
    };
  }

  async create(name: unknown) {
    const hostName = text(name, 40);
    await this.ready();
    await this.cleanup();
    const id = randomUUID();
    const hostToken = token();
    await this.transaction(async (client) => {
      await client.query('SELECT pg_advisory_xact_lock(820032)');
      const count = await client.query<{ total: string }>(
        'SELECT count(*) AS total FROM party_rooms',
      );
      if (Number(count.rows[0]?.total) >= 12)
        throw new HttpException('Room capacity reached. Try later.', 429);
      await client.query(
        "INSERT INTO party_rooms (id, host_hash, guest_hash, host_name, expires_at) VALUES ($1,$2,$3,$4,clock_timestamp() + $5 * interval '1 hour')",
        [id, digest(hostToken), digest(inviteFor(hostToken)), hostName, ROOM_HOURS],
      );
    });
    return { id, hostToken };
  }

  async join(id: string, invite: unknown, name: unknown) {
    const guestName = text(name, 40);
    if (!validToken(invite)) throw new UnauthorizedException('Invalid invitation.');
    await this.ready();
    const guestToken = token();
    await this.transaction(async (client) => {
      const room = await this.room(client, id, true);
      if (digest(invite) !== room.guest_hash)
        throw new UnauthorizedException('Invalid invitation.');
      if (room.guest_name) throw new ConflictException('This invitation has already been used.');
      await client.query(
        'UPDATE party_rooms SET guest_name=$2, guest_session_hash=$3, revision=revision+1 WHERE id=$1',
        [id, guestName, digest(guestToken)],
      );
    });
    this.notify(id);
    return guestToken;
  }

  async snapshot(id: string, secret: unknown) {
    await this.ready();
    const state = await this.readOnlyTransaction(async (client) => {
      // A repeatable-read snapshot keeps the room and related rows consistent
      // without taking a write-blocking row lock for every SSE refresh.
      const room = await this.room(client, id);
      const role = this.role(room, secret);
      const chat = await client.query<EventRow>(
        "SELECT id, role, content, created_at FROM party_events WHERE room_id=$1 AND kind='chat' ORDER BY id DESC LIMIT 100",
        [id],
      );
      const recent = await client.query<EventRow>(
        "SELECT id, role, content, created_at FROM party_events WHERE room_id=$1 AND kind='reaction' AND created_at > clock_timestamp() - interval '5 seconds' ORDER BY id DESC LIMIT 20",
        [id],
      );
      const queue = await client.query<QueueFilm>(
        'SELECT * FROM party_queue WHERE room_id=$1 ORDER BY ordinal',
        [id],
      );
      const now = await client.query<{ now: Date }>('SELECT clock_timestamp() AS now');
      return {
        id,
        role,
        hostName: room.host_name,
        guestName: room.guest_name,
        revision: room.revision,
        expiresAt: room.expires_at.toISOString(),
        serverNow: now.rows[0].now.getTime(),
        invite:
          role === 'host' && !room.guest_name && validToken(secret) ? inviteFor(secret) : undefined,
        video: room.video_name
          ? {
              name: room.video_name,
              version: room.video_version,
              completed: room.video_completed,
              size: Number(room.video_size),
              uploaded: Number(room.uploaded),
              ready: videoReady(room),
              processing:
                room.video_type === MKV &&
                room.video_size === room.uploaded &&
                room.video_conversion === null,
              failed: room.video_conversion === 'failed',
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
          position: room.position,
          changedAt: room.changed_at.getTime(),
          revision: room.playback_revision,
        },
        chat: chat.rows.reverse(),
        reactions: recent.rows.reverse(),
        typing: this.typing.snapshot(id),
        call: this.calls.presence(id),
      };
    });
    // Also restarts interrupted preparation after an API restart. SSE polling
    // schedules waiting rooms once the single conversion slot is available.
    if (state.video?.processing) this.prepareMkv(id);
    return state;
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
    await this.ready();
    const film = await this.transaction(async (client) => {
      await client.query('SELECT pg_advisory_xact_lock(820032)');
      const room = await this.room(client, id, true);
      this.host(room, secret);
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
    this.notify(id);
    return { id: film.id, uploaded: Number(film.uploaded) };
  }

  async uploadQueued(id: string, secret: unknown, filmId: string, offset: number, bytes: Buffer) {
    if (!validId(filmId)) throw new NotFoundException('Film not found.');
    integer(offset, 0, MAX_VIDEO_BYTES);
    if (!bytes.length || bytes.length > CHUNK_BYTES)
      throw new BadRequestException('Invalid chunk length.');
    await this.ready();
    const uploaded = await this.transaction(async (client) => {
      const room = await this.room(client, id, true);
      this.host(room, secret);
      const { rows } = await client.query<QueueFilm>(
        'SELECT * FROM party_queue WHERE room_id=$1 AND id=$2',
        [id, filmId],
      );
      const film = rows[0];
      if (!film) throw new NotFoundException('Film not found.');
      const current = Number(film.uploaded);
      if (offset !== current || current + bytes.length > Number(film.size))
        throw new ConflictException('Upload offset changed. Select the same file to resume.');
      await this.writeChunk(this.mediaPath(filmId, 0), film.type, current, bytes);
      const next = current + bytes.length;
      await client.query('UPDATE party_queue SET uploaded=$2 WHERE id=$1', [filmId, next]);
      await client.query('UPDATE party_rooms SET revision=revision+1 WHERE id=$1', [id]);
      return next;
    });
    this.notify(id);
    return { uploaded };
  }

  async removeQueued(id: string, secret: unknown, filmId: string) {
    if (!validId(filmId)) throw new NotFoundException('Film not found.');
    await this.ready();
    await this.transaction(async (client) => {
      await client.query('SELECT pg_advisory_xact_lock(820032)');
      this.host(await this.room(client, id, true), secret);
      const result = await client.query('DELETE FROM party_queue WHERE room_id=$1 AND id=$2', [
        id,
        filmId,
      ]);
      if (!result.rowCount) throw new NotFoundException('Film not found.');
      await rm(this.mediaPath(filmId, 0), { force: true });
      await client.query('UPDATE party_rooms SET revision=revision+1 WHERE id=$1', [id]);
    });
    this.notify(id);
    return this.snapshot(id, secret);
  }

  async moveQueued(id: string, secret: unknown, body: Record<string, unknown>) {
    const filmId = body.id;
    if (typeof filmId !== 'string' || !validId(filmId))
      throw new NotFoundException('Film not found.');
    const direction = body.direction;
    if (direction !== -1 && direction !== 1)
      throw new BadRequestException('Invalid playlist direction.');
    await this.ready();
    await this.transaction(async (client) => {
      this.host(await this.room(client, id, true), secret);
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
    this.notify(id);
    return this.snapshot(id, secret);
  }

  async selectQueued(id: string, secret: unknown, body: Record<string, unknown>) {
    const filmId = body.id;
    if (typeof filmId !== 'string' || !validId(filmId))
      throw new NotFoundException('Film not found.');
    const version = integer(body.version, 0, 2_147_483_647);
    if (body.onlyIfCompleted !== undefined && typeof body.onlyIfCompleted !== 'boolean')
      throw new BadRequestException('Invalid automatic selection condition.');
    await this.ready();
    const previous = await this.transaction(async (client) => {
      await client.query('SELECT pg_advisory_xact_lock(820032)');
      const room = await this.room(client, id, true);
      this.role(room, secret);
      this.checkVersion(room, version);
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
      await client.query(
        `UPDATE party_rooms SET active_media_id=$2, video_name=$3, video_type=$4,
          video_fingerprint=$5, video_size=$6, uploaded=$6, video_conversion=NULL,
          video_completed=false, video_version=video_version+1, playing=false, position=0,
          changed_at=clock_timestamp(), revision=revision+1,
          playback_revision=playback_revision+1 WHERE id=$1`,
        [id, film.id, film.name, film.type, film.fingerprint, film.size],
      );
      await client.query('DELETE FROM party_queue WHERE id=$1', [film.id]);
      return room;
    });
    if (previous.video_name)
      await this.removeMedia(id, previous.video_version, previous.active_media_id);
    this.notify(id);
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
    await this.ready();
    const previous = await this.transaction(async (client) => {
      await client.query('SELECT pg_advisory_xact_lock(820032)');
      const room = await this.room(client, id, true);
      this.host(room, secret);
      if (room.video_name) {
        if (
          room.video_name === name &&
          Number(room.video_size) === size &&
          room.video_type === type &&
          room.video_fingerprint === fingerprint &&
          Number(room.uploaded) < size
        )
          return undefined;
        if (!room.video_completed && room.video_conversion !== 'failed')
          throw new ConflictException('Finish the current film before choosing the next one.');
      }
      await this.checkCapacity(client, size, type, id);
      await client.query(
        `UPDATE party_rooms
         SET video_name=$2, video_size=$3, video_type=$4, video_fingerprint=$5,
             uploaded=0, video_conversion=NULL, video_completed=false, active_media_id=NULL,
             video_version=video_version+1, playing=false, position=0,
             changed_at=clock_timestamp(), revision=revision+1,
             playback_revision=playback_revision+1
         WHERE id=$1`,
        [id, name, size, type, fingerprint],
      );
      return room.video_name ? room : undefined;
    });
    if (previous) await this.removeMedia(id, previous.video_version, previous.active_media_id);
    this.notify(id);
    return this.snapshot(id, secret);
  }

  async upload(id: string, secret: unknown, offset: number, bytes: Buffer, version: number) {
    integer(offset, 0, MAX_VIDEO_BYTES);
    if (!bytes.length || bytes.length > CHUNK_BYTES)
      throw new BadRequestException('Invalid chunk length.');
    await this.ready();
    const result = await this.transaction(async (client) => {
      const room = await this.room(client, id, true);
      this.host(room, secret);
      this.checkVersion(room, version);
      const current = Number(room.uploaded);
      if (
        !room.video_name ||
        offset !== current ||
        current + bytes.length > Number(room.video_size)
      )
        throw new ConflictException('Upload offset changed. Refresh and retry the same file.');
      await this.writeChunk(this.activePath(room), room.video_type, current, bytes);
      const next = current + bytes.length;
      await client.query('UPDATE party_rooms SET uploaded=$2, revision=revision+1 WHERE id=$1', [
        id,
        next,
      ]);
      return {
        uploaded: next,
        convert: room.video_type === MKV && next === Number(room.video_size),
      };
    });
    if (result.convert) this.prepareMkv(id);
    this.notify(id);
    return { uploaded: result.uploaded };
  }

  async media(id: string, secret: unknown, version: number) {
    await this.ready();
    return this.transaction(async (client) => {
      const room = await this.room(client, id);
      this.role(room, secret);
      this.checkVersion(room, version);
      if (!room.video_type || !videoReady(room)) throw new NotFoundException('Video is not ready.');
      return room.video_type === MKV
        ? { path: this.convertedPath(id, room.video_version), type: 'video/mp4' }
        : { path: this.activePath(room), type: room.video_type };
    });
  }

  async control(id: string, secret: unknown, body: Record<string, unknown>) {
    const state = playback(body.position, body.playing);
    const expectedPlaybackRevision = integer(body.expectedPlaybackRevision, 0, 2_147_483_647);
    const completed = body.completed ?? false;
    if (typeof completed !== 'boolean' || (completed && state.playing))
      throw new BadRequestException('Invalid video completion state.');
    await this.ready();
    await this.transaction(async (client) => {
      const room = await this.room(client, id, true);
      this.role(room, secret);
      this.checkVersion(room, integer(body.version, 0, 2_147_483_647));
      if (!videoReady(room)) throw new ConflictException('Video is not ready.');
      if (expectedPlaybackRevision !== room.playback_revision)
        throw new ConflictException('Playback changed elsewhere. Refresh and try again.');
      const updated = await client.query(
        `UPDATE party_rooms
         SET position=$2, playing=$3,
             video_completed=$4,
             changed_at=clock_timestamp(), revision=revision+1,
             playback_revision=playback_revision+1
         WHERE id=$1 AND playback_revision=$5`,
        [id, state.position, state.playing, completed, expectedPlaybackRevision],
      );
      if (updated.rowCount !== 1)
        throw new ConflictException('Playback changed elsewhere. Refresh and try again.');
    });
    this.notify(id);
    return this.snapshot(id, secret);
  }

  async call(id: string, secret: unknown, body: Record<string, unknown>) {
    await this.ready();
    return this.transaction(async (client) => {
      const room = await this.room(client, id, true);
      const role = this.role(room, secret);
      const exchange = this.calls.exchange(id, role, body);
      return { ...exchange, ...callIceServers(id, body.session as string) };
    });
  }

  async setTyping(id: string, secret: unknown, value: unknown) {
    if (typeof value !== 'boolean') throw new BadRequestException('Invalid typing state.');
    await this.ready();
    const role = await this.transaction(async (client) => {
      const room = await this.room(client, id);
      return this.role(room, secret);
    });
    this.typing.set(id, role, value);
    return { ok: true };
  }

  async event(id: string, secret: unknown, kind: 'chat' | 'reaction', value: unknown) {
    const content = text(value, kind === 'chat' ? 500 : 10);
    if (kind === 'reaction' && !reactions.some((emoji) => emoji === content))
      throw new BadRequestException('Unknown reaction.');
    await this.ready();
    const role = await this.transaction(async (client) => {
      const room = await this.room(client, id, true);
      const currentRole = this.role(room, secret);
      const recent = await client.query(
        "SELECT 1 FROM party_events WHERE room_id=$1 AND role=$2 AND kind=$3 AND created_at > clock_timestamp() - interval '500 milliseconds' LIMIT 1",
        [id, currentRole, kind],
      );
      if (recent.rowCount) throw new HttpException('Please slow down.', 429);
      await client.query(
        'INSERT INTO party_events(room_id, role, kind, content) VALUES ($1,$2,$3,$4)',
        [id, currentRole, kind, content],
      );
      await client.query(
        'DELETE FROM party_events WHERE room_id=$1 AND kind=$2 AND id NOT IN (SELECT id FROM party_events WHERE room_id=$1 AND kind=$2 ORDER BY id DESC LIMIT $3)',
        [id, kind, kind === 'chat' ? 100 : 20],
      );
      await client.query('UPDATE party_rooms SET revision=revision+1 WHERE id=$1', [id]);
      return currentRole;
    });
    if (kind === 'chat') this.typing.set(id, role, false);
    this.notify(id);
    return { ok: true };
  }

  private async cleanup() {
    this.calls.sweep();
    await this.ready();
    await this.transaction(async (client) => {
      const { rows } = await client.query<Pick<Room, 'id' | 'video_version' | 'active_media_id'>>(
        'SELECT id, video_version, active_media_id FROM party_rooms WHERE expires_at <= clock_timestamp() FOR UPDATE SKIP LOCKED',
      );
      for (const { id, video_version, active_media_id } of rows) {
        this.typing.delete(id);
        this.calls.delete(id);
        // Wait for the process to close, not its database update (which also
        // takes the room lock), before deleting media.
        if (this.conversion?.id === id) await this.conversion.stop();
        const queue = await client.query<{ id: string }>(
          'SELECT id FROM party_queue WHERE room_id=$1',
          [id],
        );
        for (const film of queue.rows) await rm(this.mediaPath(film.id, 0), { force: true });
        await this.removeMedia(id, video_version, active_media_id);
        await client.query('DELETE FROM party_rooms WHERE id=$1', [id]);
        this.notify(id);
      }
    });
  }

  async close(id: string, secret: unknown) {
    await this.ready();
    await this.transaction(async (client) => {
      const room = await this.room(client, id, true);
      this.host(room, secret);
      await client.query('UPDATE party_rooms SET expires_at=clock_timestamp() WHERE id=$1', [id]);
    });
    this.notify(id);
    await this.cleanup();
    return { ok: true };
  }

  async onModuleDestroy() {
    this.closing = true;
    clearInterval(this.sweep);
    this.typing.clear();
    this.calls.clear();
    const conversion = this.conversion;
    if (conversion) {
      await conversion.stop();
      await conversion.finished;
    }
    this.signals.emit('shutdown');
    this.signals.removeAllListeners();
    await this.pool?.end();
  }
}
