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
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { mkdir, open, readdir, rename, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { EventEmitter } from 'node:events';
import { Pool, type PoolClient } from 'pg';
import Redis from 'ioredis';
import { bufferTransition, waitingParticipants } from './party.buffering';
import { PARTY_SCHEMA } from './party.schema';
import { startMkvConversion } from './party.media';
import { playbackDue, playLeadMs, probeMediaDuration } from './party.playback';
import { hlsAsset, startHlsPreparation, type HlsStatus } from './party.hls';
import { PartyObjectStorage } from './party.storage';
import { PartyTyping } from './party.typing';
import { PartySfuService } from './party.sfu';
import {
  defaultMediaPermissions,
  mediaPermissionChange,
  requireModerationTarget,
  type MediaPermissions,
} from './party.moderation';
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
  type ParticipantRole,
  participantRole as legacyRole,
  roomCapacity,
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
  hls_status: Exclude<HlsStatus, 'idle'> | null;
  hls_version: number | null;
  video_version: number;
  playback_revision: number;
  video_completed: boolean;
  auto_next: boolean;
  video_duration: number | null;
  duration_checked: boolean;
  upload_pending: boolean;
  video_size: string;
  uploaded: string;
  playing: boolean;
  position: number;
  changed_at: Date;
  buffering_ids: string[];
  buffer_again_at: Date | null;
  max_participants: number;
  room_locked: boolean;
};
type Participant = {
  id: string;
  room_id: string;
  token_hash: string;
  name: string;
  role: ParticipantRole;
  status: 'active' | 'left' | 'kicked';
  joined_at: Date;
  joined_via_invite_id: string | null;
  allow_microphone: boolean;
  allow_camera: boolean;
  allow_screen_share: boolean;
};
type MediaRow = Pick<Participant, 'allow_microphone' | 'allow_camera' | 'allow_screen_share'>;
function mediaPermissions(member: MediaRow): MediaPermissions {
  return {
    microphone: member.allow_microphone,
    camera: member.allow_camera,
    screenShare: member.allow_screen_share,
  };
}
type ModerationRow = {
  id: string;
  actor_name: string;
  target_name: string | null;
  action: string;
  created_at: Date;
};
type InviteRow = {
  id: string;
  role: 'moderator' | 'participant';
  max_uses: number;
  uses: number;
  expires_at: Date;
  revoked_at: Date | null;
};
type QueueFilm = {
  id: string;
  ordinal: string;
  name: string;
  type: string;
  fingerprint: string;
  size: string;
  uploaded: string;
  upload_pending: boolean;
  duration: number | null;
  duration_checked: boolean;
};
const MKV = 'video/x-matroska';
const videoReady = (room: Room) =>
  !!room.video_name &&
  room.video_size === room.uploaded &&
  (room.video_type !== MKV || room.video_conversion === 'ready');

type EventRow = {
  id: string;
  role: Role;
  content: string;
  created_at: Date;
  participant_id: string | null;
  participant_name: string | null;
};
const PARTY_EVENTS_CHANNEL = 'mahoura:party:events:v1';

@Injectable()
export class PartyService implements OnModuleDestroy {
  private readonly logger = new Logger(PartyService.name);
  private readonly pool?: Pool;
  private schema?: Promise<void>;
  private readonly directory = resolve(process.env.PARTY_MEDIA_DIR ?? '.party-media');
  private readonly objects = new PartyObjectStorage(this.directory);
  private readonly signals = new EventEmitter();
  private readonly instanceId = randomUUID();
  private readonly redisPublisher?: Redis;
  private readonly redisSubscriber?: Redis;
  private readonly sfu = new PartySfuService();
  private readonly typing = new PartyTyping((id) => this.notify(id));
  private readonly sweep?: ReturnType<typeof setInterval>;
  private readonly uploadSweep?: ReturnType<typeof setInterval>;
  private readonly playbackTimer?: ReturnType<typeof setInterval>;
  private readonly durationTimer?: ReturnType<typeof setInterval>;
  private playbackWork?: Promise<void>;
  private playbackRetryAt = 0;
  private durationWork?: Promise<void>;
  private uploadSweepRunning = false;
  private deletionSweep?: Promise<void>;
  private closing = false;
  private hlsJob?: {
    stop: () => void;
    finished: Promise<void>;
  };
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
      this.uploadSweep = setInterval(() => {
        void this.recoverUploads();
      }, 5000);
      this.uploadSweep.unref();
      this.playbackTimer = setInterval(() => {
        if (this.closing || this.playbackWork || Date.now() < this.playbackRetryAt) return;
        this.playbackWork = this.advanceFinishedRooms()
          .catch(() => {
            this.playbackRetryAt = Date.now() + 5000;
            this.logger.warn('Playback completion sweep failed');
          })
          .finally(() => {
            this.playbackWork = undefined;
          });
      }, 500);
      this.playbackTimer.unref();
      this.durationTimer = setInterval(() => {
        if (this.closing || this.durationWork) return;
        this.durationWork = this.recoverDuration()
          .catch(() => this.logger.warn('Media duration probe will be retried'))
          .finally(() => {
            this.durationWork = undefined;
          });
      }, 5000);
      this.durationTimer.unref();
    }
    const { REDIS_HOST, REDIS_PASSWORD } = process.env;
    if (REDIS_HOST && REDIS_PASSWORD) {
      const redisOptions = {
        host: REDIS_HOST,
        port: Number(process.env.REDIS_PORT ?? 6379),
        password: REDIS_PASSWORD,
        lazyConnect: false,
        maxRetriesPerRequest: 1,
        retryStrategy: (times: number) => Math.min(times * 500, 5000),
      };
      const publisher = new Redis(redisOptions);
      const subscriber = new Redis(redisOptions);
      this.redisPublisher = publisher;
      this.redisSubscriber = subscriber;
      publisher.on('error', () => this.logger.warn('Party Redis publisher unavailable'));
      subscriber.on('error', () => this.logger.warn('Party Redis subscriber unavailable'));
      subscriber.on('message', (channel, payload) => {
        if (channel !== PARTY_EVENTS_CHANNEL) return;
        try {
          const message = JSON.parse(payload) as {
            roomId?: string;
            source?: string;
            type?: string;
            participantId?: string;
            role?: Role;
            typing?: boolean;
          };
          if (!message.roomId || message.source === this.instanceId) return;
          if (
            message.type === 'typing' &&
            typeof message.participantId === 'string' &&
            (message.role === 'host' || message.role === 'guest') &&
            typeof message.typing === 'boolean'
          ) {
            this.typing.set(
              message.roomId,
              message.participantId,
              message.role,
              message.typing,
              false,
            );
          }
          this.signals.emit(message.roomId);
        } catch {
          this.logger.warn('Ignored malformed party Redis notification');
        }
      });
      void subscriber.subscribe(PARTY_EVENTS_CHANNEL).catch(() => {
        this.logger.warn('Could not subscribe to party Redis notifications');
      });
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

  private async member(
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

  private requireManager(member: Participant) {
    if (member.role !== 'owner' && member.role !== 'moderator')
      throw new ForbiddenException('Only the room owner or a moderator can do this.');
  }

  private requireOwner(member: Participant) {
    if (member.role !== 'owner') throw new ForbiddenException('Only the room owner can do this.');
  }

  private async syncMembership(client: PoolClient, roomId: string) {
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

  // Both local and object-storage deletion are durable, post-commit work.
  private async queueObjectDelete(client: PoolClient, path: string, prefix = false) {
    const key = this.objects.key(path) + (prefix ? '/' : '');
    await client.query(
      'INSERT INTO party_object_deletions(object_key,is_prefix) VALUES($1,$2) ON CONFLICT DO NOTHING',
      [key, prefix],
    );
  }

  // Session-level lock fences publication and deletion of the same immutable
  // asset. No room row is locked during remote I/O.
  private async withAssetLock<T>(key: string, work: () => Promise<T>): Promise<T> {
    if (!this.pool) throw new ServiceUnavailableException('Party database is not configured.');
    const connection = await this.pool.connect();
    connection.on('error', () => this.logger.warn('Media asset lock connection failed'));
    try {
      const result = await connection.query<{ locked: boolean }>(
        'SELECT pg_try_advisory_lock(820040, hashtext($1)) AS locked',
        [key],
      );
      if (!result.rows[0]?.locked)
        throw new ServiceUnavailableException('Media is being processed. Try again shortly.');
      return await work();
    } finally {
      // Destroy the connection to unconditionally release the session lock.
      connection.release(true);
    }
  }

  private async finalizeUpload(id: string, version: number, filmId?: string) {
    const path = filmId ? this.mediaPath(filmId, 0) : this.mediaPath(id, version);
    // An active upload is always addressed by room id + version.
    await this.withAssetLock(this.objects.key(path), async () => {
      const candidate = await this.readOnlyTransaction(async (client) => {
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
      await this.objects.publish(path, candidate);
      const committed = await this.transaction(async (client) => {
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
        await this.clearUploadStaging(path);
        if (!filmId && candidate === MKV) this.prepareMkv(id);
        this.notify(id);
      } else {
        await this.transaction((client) => this.queueObjectDelete(client, path));
      }
    });
  }

  private async recoverUploads() {
    if (this.closing || this.uploadSweepRunning || !this.objects.enabled) return;
    this.uploadSweepRunning = true;
    try {
      await this.ready();
      const pending = await this.readOnlyTransaction(async (client) => {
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

  private async queueMediaDelete(
    client: PoolClient,
    id: string,
    version: number,
    mediaId: string | null,
  ) {
    await this.queueObjectDelete(
      client,
      mediaId ? this.mediaPath(mediaId, 0) : this.mediaPath(id, version),
    );
    await this.queueObjectDelete(client, this.convertedPath(id, version));
    await this.queueObjectDelete(client, this.hlsPath(id, version), true);
  }

  private drainObjectDeletes() {
    this.deletionSweep ??= this.runObjectDeletes().finally(() => {
      this.deletionSweep = undefined;
    });
    return this.deletionSweep;
  }

  private async runObjectDeletes() {
    try {
      const pending = await this.readOnlyTransaction(async (client) => {
        const { rows } = await client.query<{ object_key: string; is_prefix: boolean }>(
          'SELECT object_key,is_prefix FROM party_object_deletions ORDER BY queued_at LIMIT 30',
        );
        return rows;
      });
      for (const item of pending) {
        try {
          await this.withAssetLock(item.object_key, async () => {
            const exists = await this.readOnlyTransaction(async (client) => {
              const result = await client.query(
                'SELECT 1 FROM party_object_deletions WHERE object_key=$1',
                [item.object_key],
              );
              return !!result.rowCount;
            });
            if (!exists) return;
            const relative = item.object_key.slice('media/'.length).replace(/\/$/, '');
            const path = resolve(this.directory, relative);
            if (
              !item.object_key.startsWith('media/') ||
              this.objects.key(path) !== `media/${relative}`
            )
              throw new Error('Invalid cleanup path.');
            await this.objects.remove(item.object_key, item.is_prefix);
            await rm(path, { force: true, recursive: item.is_prefix });
            await this.transaction(async (client) => {
              await client.query('DELETE FROM party_object_deletions WHERE object_key=$1', [
                item.object_key,
              ]);
            });
          });
        } catch {
          this.logger.warn('Media cleanup will be retried');
        }
      }
    } catch {
      this.logger.warn('Media cleanup sweep failed');
    }
  }

  private async clearUploadStaging(path: string | undefined) {
    if (!this.objects.enabled || !path) return;
    await rm(path, { force: true }).catch(() => this.logger.warn('Upload staging cleanup failed'));
  }

  private checkVersion(room: Room, version: number) {
    if (version !== room.video_version)
      throw new ConflictException('The film has changed. Refresh and try again.');
  }

  private hlsPath(id: string, version: number) {
    return resolve(this.directory, `hls-${id}-${version}`);
  }

  private prepareHls() {
    if (this.closing || this.hlsJob || !this.pool) return;
    const pool = this.pool;
    let stopped = false;
    let preparation: ReturnType<typeof startHlsPreparation> | undefined;
    const finished = (async () => {
      const connection = await pool.connect();
      connection.on('error', () => {
        stopped = true;
        preparation?.stop();
      });
      try {
        const lock = await connection.query<{ locked: boolean }>(
          'SELECT pg_try_advisory_lock(820039) AS locked',
        );
        if (!lock.rows[0]?.locked || stopped) return;
        const candidate = await this.transaction(async (client) => {
          const { rows } = await client.query<Room>(
            `SELECT * FROM party_rooms
             WHERE hls_version=video_version AND hls_status IN ('queued','processing')
               AND expires_at > clock_timestamp()
             ORDER BY expires_at,id LIMIT 1 FOR UPDATE SKIP LOCKED`,
          );
          const room = rows[0];
          if (!room || stopped) return;
          await client.query(
            "UPDATE party_rooms SET hls_status='processing', revision=revision+1 WHERE id=$1",
            [room.id],
          );
          return room;
        });
        if (!candidate || stopped) return;
        const { id, video_version: version } = candidate;
        const output = this.hlsPath(id, version);
        const staging = `${output}.partial`;
        this.notify(id);
        let localInput: Awaited<ReturnType<PartyObjectStorage['encoderInput']>> | undefined;
        try {
          await rm(output, { recursive: true, force: true });
          const input =
            candidate.video_type === MKV
              ? this.convertedPath(id, version)
              : this.activePath(candidate);
          localInput = await this.objects.encoderInput(input);
          if (stopped) return;
          preparation = startHlsPreparation(
            this.directory,
            staging,
            localInput.path,
            candidate.video_type === 'video/webm' ? 'matroska' : 'mov',
          );
          if (stopped) preparation.stop();
          const success = await preparation.result.catch(() => false);
          if (stopped) return;
          await this.withAssetLock(this.objects.key(output) + '/', async () => {
            const stillCurrent = await this.readOnlyTransaction(async (client) => {
              const { rows } = await client.query<Room>(
                'SELECT * FROM party_rooms WHERE id=$1 AND expires_at > clock_timestamp()',
                [id],
              );
              const current = rows[0];
              return current?.video_version === version && current.hls_version === version;
            });
            if (!stillCurrent || stopped) return;
            if (success) {
              if (this.objects.enabled) {
                await this.objects.remove(this.objects.key(output) + '/', true);
                for (const asset of await readdir(staging)) {
                  const type = hlsAsset(asset);
                  if (type)
                    await this.objects.publish(
                      resolve(output, asset),
                      type,
                      resolve(staging, asset),
                    );
                }
              }
              await rename(staging, output);
            }
            await this.transaction(async (client) => {
              const result = await client.query(
                `UPDATE party_rooms SET hls_status=$3, revision=revision+1
                 WHERE id=$1 AND video_version=$2 AND hls_version=$2
                   AND expires_at > clock_timestamp()`,
                [id, version, success ? 'ready' : 'failed'],
              );
              if (!result.rowCount) await this.queueObjectDelete(client, output, true);
            });
          });
          this.notify(id);
        } catch (error) {
          if (stopped) return;
          await this.transaction(async (client) => {
            await client.query(
              `UPDATE party_rooms SET hls_status='failed', revision=revision+1
               WHERE id=$1 AND video_version=$2 AND hls_version=$2
                 AND hls_status='processing' AND expires_at > clock_timestamp()`,
              [id, version],
            );
          });
          this.notify(id);
          throw error;
        } finally {
          await localInput?.release();
          await rm(staging, { recursive: true, force: true });
        }
      } finally {
        // Destroy the dedicated connection so the session advisory lock is
        // released even when a query or the encoder fails.
        connection.release(true);
      }
    })()
      .catch(() => this.logger.warn('HLS preparation worker failed'))
      .finally(() => {
        this.hlsJob = undefined;
      });
    this.hlsJob = {
      stop: () => {
        stopped = true;
        preparation?.stop();
      },
      finished,
    };
  }

  async requestHls(id: string, secret: unknown, body: Record<string, unknown>) {
    const version = integer(body.version, 0, 2147483647);
    await this.ready();
    await this.transaction(async (client) => {
      const room = await this.room(client, id, true);
      this.requireManager(await this.member(client, room, secret));
      this.checkVersion(room, version);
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
    this.notify(id);
    this.prepareHls();
    return this.snapshot(id, secret);
  }

  async hlsMedia(id: string, secret: unknown, version: number, asset: string) {
    await this.ready();
    const authorize = () =>
      this.readOnlyTransaction(async (client) => {
        const room = await this.room(client, id);
        await this.member(client, room, secret);
        this.checkVersion(room, version);
        const type = hlsAsset(asset);
        if (!type || room.hls_version !== version || room.hls_status !== 'ready')
          throw new NotFoundException('Adaptive video is not ready.');
        return type;
      });
    const type = await authorize();
    const folder = this.hlsPath(id, version);
    return this.objects.asset(resolve(folder, asset), type, (publish) =>
      this.withAssetLock(this.objects.key(folder) + '/', async () => {
        await authorize();
        await publish();
      }),
    );
  }

  private prepareMkv(id: string) {
    if (this.closing || this.conversion) return;
    let version = 0;
    let output = '';
    let job: ReturnType<typeof startMkvConversion> | undefined;
    let input: Awaited<ReturnType<PartyObjectStorage['encoderInput']>> | undefined;
    const finished = this.readOnlyTransaction(async (client) => {
      const { rows } = await client.query<Room>(
        'SELECT * FROM party_rooms WHERE id=$1 AND expires_at > clock_timestamp()',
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
      return room;
    })
      .then(async (room) => {
        if (!room || this.closing) return;
        version = room.video_version;
        output = this.convertedPath(id, version);
        input = await this.objects.encoderInput(this.activePath(room));
        if (this.closing) return;
        job = startMkvConversion(input.path, output);
      })
      .then(async () => {
        if (!job) return;
        const success = await job.result.catch(() => false);
        if (this.closing) return;
        await this.withAssetLock(this.objects.key(output), async () => {
          const stillCurrent = await this.readOnlyTransaction(async (client) => {
            const { rows } = await client.query<Room>(
              'SELECT * FROM party_rooms WHERE id=$1 AND expires_at > clock_timestamp()',
              [id],
            );
            return rows[0]?.video_version === version;
          });
          const duration =
            stillCurrent && success ? await probeMediaDuration(output, 'video/mp4') : null;
          if (stillCurrent && success) await this.objects.publish(output, 'video/mp4');
          else await rm(output, { force: true });
          await this.transaction(async (client) => {
            const result = await client.query(
              `UPDATE party_rooms SET video_conversion=$3, video_duration=$4,
               duration_checked=true, revision=revision+1
               WHERE id=$1 AND video_version=$2 AND expires_at > clock_timestamp()`,
              [id, version, success ? 'ready' : 'failed', duration],
            );
            if (!result.rowCount) await this.queueObjectDelete(client, output);
          });
        });
        if (!success) this.logger.warn(`MKV conversion failed for room ${id}`);
        this.notify(id);
      })
      .catch(async () => {
        await job?.stop();
        this.logger.warn(`Could not save conversion result for room ${id}`);
      })
      .finally(async () => {
        try {
          await input?.release().catch(() => this.logger.warn('Encoder staging cleanup failed'));
        } finally {
          this.conversion = undefined;
        }
      });
    this.conversion = { id, stop: () => job?.stop() ?? Promise.resolve(true), finished };
  }

  notify(id: string) {
    this.signals.emit(id);
    if (this.redisPublisher) {
      const payload = JSON.stringify({ roomId: id, source: this.instanceId });
      void this.redisPublisher.publish(PARTY_EVENTS_CHANNEL, payload).catch(() => {
        this.logger.warn('Could not publish party room notification');
      });
    }
  }

  private publishTyping(id: string, participantId: string, role: Role, typing: boolean) {
    if (!this.redisPublisher) return;
    void this.redisPublisher
      .publish(
        PARTY_EVENTS_CHANNEL,
        JSON.stringify({
          type: 'typing',
          roomId: id,
          source: this.instanceId,
          participantId,
          role,
          typing,
        }),
      )
      .catch(() => this.logger.warn('Could not publish party typing presence'));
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
    await this.ready();
    await this.cleanup();
    const id = randomUUID();
    const hostToken = token();
    const initialInvite = inviteFor(hostToken);
    const ownerId = randomUUID();
    await this.transaction(async (client) => {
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
    await this.ready();
    const participantToken = token();
    await this.transaction(async (client) => {
      const room = await this.room(client, id, true);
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
      await this.syncMembership(client, id);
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
      await this.syncMembership(client, id);
      await client.query('UPDATE party_rooms SET revision=revision+1 WHERE id=$1', [id]);
    });
    this.notify(id);
    return participantToken;
  }

  async snapshot(id: string, secret: unknown) {
    await this.ready();
    const state = await this.readOnlyTransaction(async (client) => {
      // A repeatable-read snapshot keeps the room and related rows consistent
      // without taking a write-blocking row lock for every SSE refresh.
      const room = await this.room(client, id);
      const member = await this.member(client, room, secret);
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
          groupCall: this.sfu.enabled,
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
        chat: chat.rows.reverse(),
        reactions: recent.rows.reverse(),
        typing: this.typing.snapshot(id),
      };
    });
    // Also restarts interrupted preparation after an API restart. SSE polling
    // schedules waiting rooms once the single conversion slot is available.
    if (state.video?.processing) this.prepareMkv(id);
    if (state.video?.hlsStatus === 'queued' || state.video?.hlsStatus === 'processing')
      this.prepareHls();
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
      this.requireManager(await this.member(client, room, secret));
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
    const result = await this.transaction(async (client) => {
      const room = await this.room(client, id, true);
      this.requireManager(await this.member(client, room, secret));
      const { rows } = await client.query<QueueFilm>(
        'SELECT * FROM party_queue WHERE room_id=$1 AND id=$2',
        [id, filmId],
      );
      const film = rows[0];
      if (!film) throw new NotFoundException('Film not found.');
      const current = Number(film.uploaded);
      if (offset !== current || current + bytes.length > Number(film.size))
        throw new ConflictException('Upload offset changed. Select the same file to resume.');
      const path = this.mediaPath(filmId, 0);
      const next = current + bytes.length;
      const complete = next === Number(film.size);
      if (film.upload_pending) {
        if (!complete) throw new ConflictException('The final upload chunk is being published.');
        return { uploaded: next, pending: true };
      }
      await this.writeChunk(path, film.type, current, bytes);
      const pending = complete && this.objects.enabled;
      await client.query('UPDATE party_queue SET uploaded=$2, upload_pending=$3 WHERE id=$1', [
        filmId,
        pending ? current : next,
        pending,
      ]);
      await client.query('UPDATE party_rooms SET revision=revision+1 WHERE id=$1', [id]);
      return { uploaded: next, pending };
    });
    if (result.pending) await this.finalizeUpload(id, 0, filmId);
    this.notify(id);
    return { uploaded: result.uploaded };
  }

  async removeQueued(id: string, secret: unknown, filmId: string) {
    if (!validId(filmId)) throw new NotFoundException('Film not found.');
    await this.ready();
    await this.transaction(async (client) => {
      await client.query('SELECT pg_advisory_xact_lock(820032)');
      const room = await this.room(client, id, true);
      this.requireManager(await this.member(client, room, secret));
      const result = await client.query('DELETE FROM party_queue WHERE room_id=$1 AND id=$2', [
        id,
        filmId,
      ]);
      if (!result.rowCount) throw new NotFoundException('Film not found.');
      await this.queueObjectDelete(client, this.mediaPath(filmId, 0));
      await client.query('UPDATE party_rooms SET revision=revision+1 WHERE id=$1', [id]);
    });
    void this.drainObjectDeletes();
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
      const room = await this.room(client, id, true);
      this.requireManager(await this.member(client, room, secret));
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

  // Caller already owns the room lock. Promotion and completion are atomic.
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
      await this.queueMediaDelete(client, room.id, room.video_version, room.active_media_id);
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

  private async advanceFinishedRooms() {
    await this.ready();
    const changed = await this.transaction(async (client) => {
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
    for (const id of changed) this.notify(id);
    if (changed.length) void this.drainObjectDeletes();
  }

  // Existing media and local-file uploads may not have been probed at publication.
  // Limit recovery to one asset at a time; FFprobe and S3 downloads stay outside SQL transactions.
  private async recoverDuration() {
    await this.ready();
    const room = await this.readOnlyTransaction(async (client) => {
      const { rows } = await client.query<Room>(
        `SELECT * FROM party_rooms WHERE video_name IS NOT NULL AND NOT duration_checked
         AND video_size=uploaded AND NOT upload_pending
         AND (video_type <> $1 OR video_conversion='ready')
         AND expires_at > clock_timestamp() ORDER BY id LIMIT 1`,
        [MKV],
      );
      return rows[0];
    });
    if (!room || this.closing) return;
    const type = room.video_type === MKV ? 'video/mp4' : room.video_type;
    if (!type) return;
    const path =
      room.video_type === MKV
        ? this.convertedPath(room.id, room.video_version)
        : this.activePath(room);
    await this.withAssetLock(this.objects.key(path), async () => {
      const input = await this.objects.encoderInput(path);
      try {
        const duration = await probeMediaDuration(input.path, type);
        const changed = await this.transaction(async (client) => {
          const result = await client.query(
            `UPDATE party_rooms SET video_duration=$3, duration_checked=true, revision=revision+1
             WHERE id=$1 AND video_version=$2 AND NOT duration_checked
               AND expires_at > clock_timestamp()`,
            [room.id, room.video_version, duration],
          );
          return !!result.rowCount;
        });
        if (changed) this.notify(room.id);
      } finally {
        await input.release();
      }
    });
  }

  async clock(id: string, secret: unknown) {
    await this.ready();
    return this.readOnlyTransaction(async (client) => {
      const received = await client.query<{ now: Date }>('SELECT clock_timestamp() AS now');
      const room = await this.room(client, id);
      await this.member(client, room, secret);
      const { rows } = await client.query<{ now: Date }>('SELECT clock_timestamp() AS now');
      return {
        serverReceived: received.rows[0].now.getTime(),
        serverNow: rows[0].now.getTime(),
      };
    });
  }

  async setAutoNext(id: string, secret: unknown, value: unknown) {
    if (typeof value !== 'boolean') throw new BadRequestException('Invalid auto-next setting.');
    await this.ready();
    await this.transaction(async (client) => {
      const room = await this.room(client, id, true);
      this.requireManager(await this.member(client, room, secret));
      if (room.auto_next === value) return;
      await client.query('UPDATE party_rooms SET auto_next=$2, revision=revision+1 WHERE id=$1', [
        id,
        value,
      ]);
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
    await this.transaction(async (client) => {
      await client.query('SELECT pg_advisory_xact_lock(820032)');
      const room = await this.room(client, id, true);
      await this.member(client, room, secret);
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
      await this.activateQueued(client, room, film);
    });
    void this.drainObjectDeletes();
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
    await this.transaction(async (client) => {
      await client.query('SELECT pg_advisory_xact_lock(820032)');
      const room = await this.room(client, id, true);
      this.requireManager(await this.member(client, room, secret));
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
        await this.queueMediaDelete(client, id, room.video_version, room.active_media_id);
    });
    void this.drainObjectDeletes();
    this.notify(id);
    return this.snapshot(id, secret);
  }

  async cancelUpload(id: string, secret: unknown, version: number) {
    await this.ready();
    await this.transaction(async (client) => {
      await client.query('SELECT pg_advisory_xact_lock(820032)');
      const room = await this.room(client, id, true);
      this.requireManager(await this.member(client, room, secret));
      this.checkVersion(room, version);
      if (!room.video_name || videoReady(room) || room.video_size === room.uploaded)
        throw new ConflictException('There is no incomplete active upload to cancel.');
      await this.queueMediaDelete(client, id, version, room.active_media_id);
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
    void this.drainObjectDeletes();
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
      this.requireManager(await this.member(client, room, secret));
      this.checkVersion(room, version);
      const current = Number(room.uploaded);
      if (
        !room.video_name ||
        offset !== current ||
        current + bytes.length > Number(room.video_size)
      )
        throw new ConflictException('Upload offset changed. Refresh and retry the same file.');
      const path = this.activePath(room);
      const next = current + bytes.length;
      const complete = next === Number(room.video_size);
      if (room.upload_pending) {
        if (!complete) throw new ConflictException('The final upload chunk is being published.');
        return { uploaded: next, pending: true, convert: false };
      }
      await this.writeChunk(path, room.video_type, current, bytes);
      const pending = complete && this.objects.enabled;
      await client.query(
        'UPDATE party_rooms SET uploaded=$2, upload_pending=$3, revision=revision+1 WHERE id=$1',
        [id, pending ? current : next, pending],
      );
      return { uploaded: next, pending, convert: !pending && room.video_type === MKV && complete };
    });
    if (result.pending) await this.finalizeUpload(id, version);
    else if (result.convert) this.prepareMkv(id);
    this.notify(id);
    return { uploaded: result.uploaded };
  }

  async media(id: string, secret: unknown, version: number) {
    await this.ready();
    const authorize = () =>
      this.readOnlyTransaction(async (client) => {
        const room = await this.room(client, id);
        await this.member(client, room, secret);
        this.checkVersion(room, version);
        if (!room.video_type || !videoReady(room))
          throw new NotFoundException('Video is not ready.');
        return room.video_type === MKV
          ? { path: this.convertedPath(id, room.video_version), type: 'video/mp4' }
          : { path: this.activePath(room), type: room.video_type };
      });
    const asset = await authorize();
    return this.objects.asset(asset.path, asset.type, (publish) =>
      this.withAssetLock(this.objects.key(asset.path), async () => {
        await authorize();
        await publish();
      }),
    );
  }

  async reportBuffering(id: string, secret: unknown, body: Record<string, unknown>) {
    const version = integer(body.version, 0, 2_147_483_647);
    const revision = integer(body.expectedPlaybackRevision, 0, 2_147_483_647);
    const waiting = body.waiting;
    if (typeof waiting !== 'boolean') throw new BadRequestException('Invalid buffering state.');
    await this.ready();
    const changed = await this.transaction(async (client) => {
      const room = await this.room(client, id, true);
      const member = await this.member(client, room, secret, true);
      this.checkVersion(room, version);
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
    if (changed) this.notify(id);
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
    await this.ready();
    await this.transaction(async (client) => {
      const room = await this.room(client, id, true);
      const member = await this.member(client, room, secret);
      this.checkVersion(room, integer(body.version, 0, 2_147_483_647));
      if (!videoReady(room)) throw new ConflictException('Video is not ready.');
      if (expectedPlaybackRevision !== room.playback_revision)
        throw new ConflictException('Playback changed elsewhere. Refresh and try again.');
      if (completed) {
        this.requireManager(member);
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
    if (completed) void this.drainObjectDeletes();
    this.notify(id);
    return this.snapshot(id, secret);
  }

  async callToken(id: string, secret: unknown) {
    await this.ready();
    // Hold the room and participant row locks until the token is minted. This
    // fences token issuance against a concurrent kick, leave or room close.
    return this.transaction(async (client) => {
      const room = await this.room(client, id, true);
      const member = await this.member(client, room, secret, true);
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
    await this.ready();
    const role = await this.transaction(async (client) => {
      const room = await this.room(client, id);
      const member = await this.member(client, room, secret);
      return { id: member.id, role: legacyRole(member.role) };
    });
    this.typing.set(id, role.id, role.role, value);
    this.publishTyping(id, role.id, role.role, value);
    return { ok: true };
  }

  async event(id: string, secret: unknown, kind: 'chat' | 'reaction', value: unknown) {
    const content = text(value, kind === 'chat' ? 500 : 10);
    if (kind === 'reaction' && !reactions.some((emoji) => emoji === content))
      throw new BadRequestException('Unknown reaction.');
    await this.ready();
    const member = await this.transaction(async (client) => {
      const room = await this.room(client, id, true);
      const current = await this.member(client, room, secret, true);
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
      this.typing.set(id, member.id, member.role, false);
      this.publishTyping(id, member.id, member.role, false);
    }
    this.notify(id);
    return { ok: true };
  }

  async heartbeat(id: string, secret: unknown) {
    await this.ready();
    await this.transaction(async (client) => {
      const room = await this.room(client, id);
      const member = await this.member(client, room, secret);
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

  async createInvite(id: string, secret: unknown, body: Record<string, unknown>) {
    const maxUses = integer(body.maxUses ?? 1, 1, 7);
    const expiresInMinutes = integer(body.expiresInMinutes ?? 1440, 5, 10080);
    const role = body.role ?? 'participant';
    if (role !== 'participant' && role !== 'moderator')
      throw new BadRequestException('Invalid invitation role.');
    await this.ready();
    const inviteToken = token();
    const result = await this.transaction(async (client) => {
      const room = await this.room(client, id, true);
      const member = await this.member(client, room, secret, true);
      this.requireManager(member);
      if (role === 'moderator') this.requireOwner(member);
      await client.query(
        `UPDATE party_participants SET status='left',left_at=clock_timestamp()
         WHERE room_id=$1 AND status='active' AND role <> 'owner'
           AND last_seen_at < clock_timestamp() - interval '5 minutes'`,
        [id],
      );
      await this.syncMembership(client, id);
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
    this.notify(id);
    // The raw invitation is returned once and is never persisted.
    return { ...result, invite: inviteToken };
  }

  async revokeInvite(id: string, secret: unknown, inviteId: string) {
    if (!validId(inviteId)) throw new NotFoundException('Invitation not found.');
    await this.ready();
    await this.transaction(async (client) => {
      const room = await this.room(client, id, true);
      const member = await this.member(client, room, secret, true);
      this.requireManager(member);
      const result = await client.query(
        `UPDATE party_invites SET revoked_at=clock_timestamp()
         WHERE room_id=$1 AND id=$2 AND revoked_at IS NULL`,
        [id, inviteId],
      );
      if (!result.rowCount) throw new NotFoundException('Invitation not found.');
      await client.query('UPDATE party_rooms SET revision=revision+1 WHERE id=$1', [id]);
    });
    this.notify(id);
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
    await this.ready();
    await this.transaction(async (client) => {
      const room = await this.room(client, id, true);
      const actor = await this.member(client, room, secret, true);
      this.requireManager(actor);
      if (room.room_locked === locked) return;
      await client.query('UPDATE party_rooms SET room_locked=$2,revision=revision+1 WHERE id=$1', [
        id,
        locked,
      ]);
      await this.recordModeration(client, id, actor, locked ? 'Room locked' : 'Room unlocked');
    });
    this.notify(id);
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
    await this.ready();
    await this.transaction(async (client) => {
      const room = await this.room(client, id, true);
      const actor = await this.member(client, room, secret, true);
      this.requireManager(actor);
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
    this.notify(id);
    return this.snapshot(id, secret);
  }

  async removeParticipant(id: string, secret: unknown, participantId: string) {
    if (!validId(participantId)) throw new NotFoundException('Participant not found.');
    await this.ready();
    await this.transaction(async (client) => {
      const room = await this.room(client, id, true);
      const actor = await this.member(client, room, secret, true);
      this.requireManager(actor);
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
      await this.syncMembership(client, id);
      await client.query('UPDATE party_rooms SET revision=revision+1 WHERE id=$1', [id]);
    });
    this.typing.remove(id, participantId);
    this.notify(id);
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
    await this.ready();
    await this.transaction(async (client) => {
      const room = await this.room(client, id, true);
      const actor = await this.member(client, room, secret, true);
      this.requireOwner(actor);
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
      await this.syncMembership(client, id);
      await client.query('UPDATE party_rooms SET revision=revision+1 WHERE id=$1', [id]);
    });
    this.notify(id);
    return this.snapshot(id, secret);
  }

  async leave(id: string, secret: unknown) {
    await this.ready();
    let memberId = '';
    await this.transaction(async (client) => {
      const room = await this.room(client, id, true);
      const member = await this.member(client, room, secret, true);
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
      await this.syncMembership(client, id);
      await client.query('UPDATE party_rooms SET revision=revision+1 WHERE id=$1', [id]);
    });
    this.typing.remove(id, memberId);
    this.notify(id);
    return { ok: true };
  }

  private async cleanup() {
    await this.ready();
    const ids = await this.readOnlyTransaction(async (client) => {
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
        const outcome = await this.transaction(async (client) => {
          // All mutation paths acquire the room before participant rows.
          const { rows } = await client.query<Room & { expired: boolean }>(
            'SELECT *, expires_at <= clock_timestamp() AS expired FROM party_rooms WHERE id=$1 FOR UPDATE SKIP LOCKED',
            [id],
          );
          const room = rows[0];
          if (!room) return;
          if (room.expired) {
            if (this.sfu.enabled) await this.sfu.deleteRoom(id);
            if (this.conversion?.id === id) await this.conversion.stop();
            const queue = await client.query<{ id: string }>(
              'SELECT id FROM party_queue WHERE room_id=$1',
              [id],
            );
            for (const film of queue.rows)
              await this.queueObjectDelete(client, this.mediaPath(film.id, 0));
            await this.queueMediaDelete(client, id, room.video_version, room.active_media_id);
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
          await this.syncMembership(client, id);
          await client.query('UPDATE party_rooms SET revision=revision+1 WHERE id=$1', [id]);
          return 'changed' as const;
        });
        if (outcome === 'expired') this.typing.delete(id);
        if (outcome) this.notify(id);
      } catch {
        this.logger.warn('Room cleanup will be retried');
      }
    }
    await this.drainObjectDeletes();
  }

  async close(id: string, secret: unknown) {
    await this.ready();
    await this.transaction(async (client) => {
      const room = await this.room(client, id, true);
      this.requireOwner(await this.member(client, room, secret));
      if (this.sfu.enabled) await this.sfu.deleteRoom(id);
      await client.query('UPDATE party_rooms SET expires_at=clock_timestamp() WHERE id=$1', [id]);
    });
    this.notify(id);
    await this.cleanup();
    return { ok: true };
  }

  async onModuleDestroy() {
    this.closing = true;
    clearInterval(this.sweep);
    clearInterval(this.uploadSweep);
    clearInterval(this.playbackTimer);
    clearInterval(this.durationTimer);
    await Promise.all([this.playbackWork, this.durationWork]);
    this.typing.clear();
    const conversion = this.conversion;
    if (conversion) {
      await conversion.stop();
      await conversion.finished;
    }
    const hls = this.hlsJob;
    if (hls) {
      hls.stop();
      await hls.finished;
    }
    this.signals.emit('shutdown');
    this.signals.removeAllListeners();
    await this.pool?.end();
    this.objects.destroy();
    await Promise.all(
      [this.redisPublisher, this.redisSubscriber].filter(Boolean).map(async (client) => {
        try {
          await client!.quit();
        } catch {
          client!.disconnect();
        }
      }),
    );
  }
}
