import { Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { readdir, rename, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { PoolClient } from 'pg';
import type { PartyDatabase } from './party.database';
import type { PartyMediaAssets } from './party.media-assets';
import { MKV, type Room } from './party.models';
import { startMkvConversion } from './party.media';
import { hlsAsset, startHlsPreparation } from './party.hls';
import { removeStaleEncoderStaging } from './party.staging';
import { probeMediaDuration } from './party.playback';
import type { PartyObjectStorage } from './party.storage';

// Owns encoder jobs. Persistence, asset publication and events are injected.
export class PartyMediaWorker {
  private readonly logger = new Logger(PartyMediaWorker.name);
  private closing = false;
  private hlsJob?: {
    stop: () => void;
    finished: Promise<void>;
  };
  private conversion?: {
    id: string;
    version: () => number | undefined;
    stop: () => Promise<boolean>;
    finished: Promise<void>;
  };

  constructor(
    private readonly db: PartyDatabase,
    private readonly assets: PartyMediaAssets,
    private readonly notify: (id: string) => void,
    private readonly enabled = true,
  ) {}

  prepareHls() {
    if (!this.enabled || this.closing || this.hlsJob || !this.db.pool) return;
    const pool = this.db.pool;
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
        const candidate = await this.db.transaction(async (client) => {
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
        const output = this.assets.hlsPath(id, version);
        const staging = `${output}.partial`;
        this.notify(id);
        let localInput: Awaited<ReturnType<PartyObjectStorage['encoderInput']>> | undefined;
        try {
          await rm(output, { recursive: true, force: true });
          const input =
            candidate.video_type === MKV
              ? this.assets.convertedPath(id, version)
              : this.assets.activePath(candidate);
          localInput = await this.assets.objects.encoderInput(input);
          if (stopped) return;
          preparation = startHlsPreparation(
            this.assets.directory,
            staging,
            localInput.path,
            candidate.video_type === 'video/webm' ? 'matroska' : 'mov',
          );
          if (stopped) preparation.stop();
          const success = await preparation.result.catch(() => false);
          if (stopped) return;
          await this.assets.withAssetLock(this.assets.objects.key(output) + '/', async () => {
            const stillCurrent = await this.db.readOnlyTransaction(async (client) => {
              const { rows } = await client.query<Room>(
                'SELECT * FROM party_rooms WHERE id=$1 AND expires_at > clock_timestamp()',
                [id],
              );
              const current = rows[0];
              return current?.video_version === version && current.hls_version === version;
            });
            if (!stillCurrent || stopped) return;
            if (success) {
              if (this.assets.objects.enabled) {
                await this.assets.objects.remove(this.assets.objects.key(output) + '/', true);
                for (const asset of await readdir(staging)) {
                  const type = hlsAsset(asset);
                  if (type)
                    await this.assets.objects.publish(
                      resolve(output, asset),
                      type,
                      resolve(staging, asset),
                    );
                }
              }
              await rename(staging, output);
            }
            await this.db.transaction(async (client) => {
              const result = await client.query(
                `UPDATE party_rooms SET hls_status=$3, revision=revision+1
                 WHERE id=$1 AND video_version=$2 AND hls_version=$2
                   AND expires_at > clock_timestamp()`,
                [id, version, success ? 'ready' : 'failed'],
              );
              if (!result.rowCount) await this.assets.queueObjectDelete(client, output, true);
            });
          });
          this.notify(id);
        } catch (error) {
          if (stopped) return;
          await this.db.transaction(async (client) => {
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

  prepareMkv(id: string) {
    if (!this.enabled || this.closing || this.conversion || !this.db.pool) return;
    const pool = this.db.pool;
    let cancelled = false;
    let connection: PoolClient | undefined;
    let version = 0;
    let versionKnown = false;
    let output = '';
    let staging = '';
    let job: ReturnType<typeof startMkvConversion> | undefined;
    let input: Awaited<ReturnType<PartyObjectStorage['encoderInput']>> | undefined;
    const finished = (async () => {
      connection = await pool.connect();
      connection.on('error', () => {
        cancelled = true;
        void job?.stop();
      });
      const lock = await connection.query<{ locked: boolean }>(
        'SELECT pg_try_advisory_lock(820038) AS locked',
      );
      if (!lock.rows[0]?.locked || cancelled || this.closing) return;
      return this.db.readOnlyTransaction(async (client) => {
        const { rows } = await client.query<Room>(
          'SELECT * FROM party_rooms WHERE id=$1 AND expires_at > clock_timestamp()',
          [id],
        );
        const room = rows[0];
        if (
          this.closing ||
          !room ||
          room.upload_pending ||
          room.video_type !== MKV ||
          room.video_size !== room.uploaded ||
          room.video_conversion !== null
        )
          return;
        return room;
      });
    })()
      .then(async (room) => {
        if (!room || this.closing || cancelled) return;
        version = room.video_version;
        versionKnown = true;
        output = this.assets.convertedPath(id, version);
        staging = `${output}.${randomUUID()}.partial`;
        input = await this.assets.objects.encoderInput(this.assets.activePath(room));
        if (this.closing || cancelled) return;
        job = startMkvConversion(input.path, staging);
      })
      .then(async () => {
        if (!job) return;
        const success = await job.result.catch(() => false);
        if (this.closing || cancelled) return;
        await this.assets.withAssetLock(this.assets.objects.key(output), async () => {
          const stillCurrent = await this.db.readOnlyTransaction(async (client) => {
            const { rows } = await client.query<Room>(
              'SELECT * FROM party_rooms WHERE id=$1 AND expires_at > clock_timestamp()',
              [id],
            );
            return rows[0]?.video_version === version;
          });
          const duration =
            stillCurrent && success ? await probeMediaDuration(staging, 'video/mp4') : null;
          if (cancelled || this.closing) return;
          if (stillCurrent && success) {
            await this.assets.objects.publish(output, 'video/mp4', staging);
            await rename(staging, output);
          }
          await this.db.transaction(async (client) => {
            const result = await client.query(
              `UPDATE party_rooms SET video_conversion=$3, video_duration=$4,
               duration_checked=true, revision=revision+1
               WHERE id=$1 AND video_version=$2 AND expires_at > clock_timestamp()`,
              [id, version, success ? 'ready' : 'failed', duration],
            );
            if (!result.rowCount) await this.assets.queueObjectDelete(client, output);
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
          if (staging)
            await rm(staging, { force: true }).catch(() =>
              this.logger.warn('Encoder output cleanup failed'),
            );
        } finally {
          connection?.release(true);
          this.conversion = undefined;
        }
      });
    this.conversion = {
      id,
      version: () => (versionKnown ? version : undefined),
      stop: () => {
        cancelled = true;
        return job?.stop() ?? Promise.resolve(true);
      },
      finished,
    };
  }

  // Existing media and local-file uploads may not have been probed at publication.
  // Limit recovery to one asset at a time; FFprobe and S3 downloads stay outside SQL transactions.
  async recoverDuration() {
    if (!this.enabled || this.closing || !this.db.pool) return;
    await this.db.ready();
    // Fence duration input staging against the orphan cleanup and other probes.
    const connection = await this.db.pool.connect();
    connection.on('error', () => this.logger.warn('Duration lock connection failed'));
    try {
      const lock = await connection.query<{ locked: boolean }>(
        'SELECT pg_try_advisory_lock(820037) AS locked',
      );
      if (!lock.rows[0]?.locked || this.closing) return;
      const room = await this.db.readOnlyTransaction(async (client) => {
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
          ? this.assets.convertedPath(room.id, room.video_version)
          : this.assets.activePath(room);
      await this.assets.withAssetLock(this.assets.objects.key(path), async () => {
        const input = await this.assets.objects.encoderInput(path);
        try {
          const duration = await probeMediaDuration(input.path, type);
          const changed = await this.db.transaction(async (client) => {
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
    } finally {
      connection.release(true);
    }
  }

  async sweepStaging() {
    if (!this.enabled || this.closing || !this.db.pool) return;
    await this.db.ready();
    const connection = await this.db.pool.connect();
    connection.on('error', () => this.logger.warn('Staging cleanup lock connection failed'));
    try {
      for (const key of [820037, 820038, 820039]) {
        const lock = await connection.query<{ locked: boolean }>(
          'SELECT pg_try_advisory_lock($1::bigint) AS locked',
          [key],
        );
        if (!lock.rows[0]?.locked || this.closing) return;
      }
      const removed = await removeStaleEncoderStaging(this.assets.directory);
      if (removed) this.logger.log(`Removed ${removed} stale encoder staging entries`);
    } finally {
      connection.release(true);
    }
  }

  // Durable room state is the queue: no browser or SSE subscriber is needed.
  async poll() {
    if (!this.enabled || this.closing) return;
    await this.db.ready();
    const active = this.conversion;
    const jobs = await this.db.readOnlyTransaction(async (client) => {
      const current = active
        ? await client.query<{ video_version: number }>(
            'SELECT video_version FROM party_rooms WHERE id=$1 AND expires_at > clock_timestamp()',
            [active.id],
          )
        : undefined;
      const mkv = !this.conversion
        ? await client.query<{ id: string }>(
            `SELECT id FROM party_rooms WHERE video_type=$1
             AND video_name IS NOT NULL AND video_size=uploaded AND NOT upload_pending
             AND video_conversion IS NULL AND expires_at > clock_timestamp()
             ORDER BY expires_at,id LIMIT 1`,
            [MKV],
          )
        : undefined;
      const hls = !this.hlsJob
        ? await client.query(
            `SELECT 1 FROM party_rooms WHERE hls_version=video_version
             AND hls_status IN ('queued','processing') AND expires_at > clock_timestamp()
             LIMIT 1`,
          )
        : undefined;
      return { mkv: mkv?.rows[0]?.id, hls: !!hls?.rowCount, current: current?.rows[0] };
    });
    if (this.closing) return;
    if (active && this.conversion === active) {
      const version = active.version();
      if (!jobs.current || (version !== undefined && jobs.current.video_version !== version))
        await active.stop();
    }
    if (jobs.mkv) this.prepareMkv(jobs.mkv);
    if (jobs.hls) this.prepareHls();
  }

  metrics() {
    return [
      '# TYPE mahoura_media_jobs_active gauge',
      `mahoura_media_jobs_active{kind="mkv"} ${this.conversion ? 1 : 0}`,
      `mahoura_media_jobs_active{kind="hls"} ${this.hlsJob ? 1 : 0}`,
      '',
    ].join('\n');
  }

  async stopRoom(id: string) {
    if (this.conversion?.id === id) await this.conversion.stop();
  }

  async destroy() {
    this.closing = true;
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
  }
}
