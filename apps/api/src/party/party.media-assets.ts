import { Logger, ServiceUnavailableException } from '@nestjs/common';
import { rm } from 'node:fs/promises';
import type { PoolClient } from 'pg';
import { resolve } from 'node:path';
import type { PartyDatabase } from './party.database';
import type { Room } from './party.models';
import { PartyObjectStorage } from './party.storage';

export class PartyMediaAssets {
  private readonly logger = new Logger(PartyMediaAssets.name);
  readonly objects: PartyObjectStorage;
  private deletionSweep?: Promise<void>;

  constructor(
    readonly directory: string,
    private readonly db: PartyDatabase,
  ) {
    this.objects = new PartyObjectStorage(directory);
  }

  mediaPath(id: string, version: number) {
    return resolve(this.directory, `${id}${version ? `.${version}` : ''}.video`);
  }
  convertedPath(id: string, version: number) {
    return resolve(this.directory, `${id}${version ? `.${version}` : ''}.mp4`);
  }

  activePath(room: Room) {
    return room.active_media_id
      ? this.mediaPath(room.active_media_id, 0)
      : this.mediaPath(room.id, room.video_version);
  }

  // Both local and object-storage deletion are durable, post-commit work.
  async queueObjectDelete(client: PoolClient, path: string, prefix = false) {
    const key = this.objects.key(path) + (prefix ? '/' : '');
    await client.query(
      'INSERT INTO party_object_deletions(object_key,is_prefix) VALUES($1,$2) ON CONFLICT DO NOTHING',
      [key, prefix],
    );
  }

  // Session-level lock fences publication and deletion of the same immutable
  // asset. No room row is locked during remote I/O.
  async withAssetLock<T>(key: string, work: () => Promise<T>): Promise<T> {
    if (!this.db.pool) throw new ServiceUnavailableException('Party database is not configured.');
    const connection = await this.db.pool.connect();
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

  async queueMediaDelete(client: PoolClient, id: string, version: number, mediaId: string | null) {
    await this.queueObjectDelete(
      client,
      mediaId ? this.mediaPath(mediaId, 0) : this.mediaPath(id, version),
    );
    await this.queueObjectDelete(client, this.convertedPath(id, version));
    await this.queueObjectDelete(client, this.hlsPath(id, version), true);
  }

  drainObjectDeletes() {
    this.deletionSweep ??= this.runObjectDeletes().finally(() => {
      this.deletionSweep = undefined;
    });
    return this.deletionSweep;
  }

  private async runObjectDeletes() {
    try {
      const pending = await this.db.readOnlyTransaction(async (client) => {
        const { rows } = await client.query<{ object_key: string; is_prefix: boolean }>(
          'SELECT object_key,is_prefix FROM party_object_deletions ORDER BY queued_at LIMIT 30',
        );
        return rows;
      });
      for (const item of pending) {
        try {
          await this.withAssetLock(item.object_key, async () => {
            const exists = await this.db.readOnlyTransaction(async (client) => {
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
            await this.db.transaction(async (client) => {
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

  async clearUploadStaging(path: string | undefined) {
    if (!this.objects.enabled || !path) return;
    await rm(path, { force: true }).catch(() => this.logger.warn('Upload staging cleanup failed'));
  }

  hlsPath(id: string, version: number) {
    return resolve(this.directory, `hls-${id}-${version}`);
  }

  async destroy() {
    await this.deletionSweep;
    this.objects.destroy();
  }
}
