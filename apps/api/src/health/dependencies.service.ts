import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { Pool } from 'pg';
import Redis from 'ioredis';
import { resolve } from 'node:path';
import { PartyObjectStorage } from '../party/party.storage';

type DependencyStatus = 'up' | 'down';
export type Readiness = {
  status: 'ok' | 'unavailable';
  checks: {
    postgres: DependencyStatus;
    redis: DependencyStatus;
    storage: DependencyStatus;
    worker: DependencyStatus | 'disabled';
  };
};

@Injectable()
export class DependenciesService implements OnModuleDestroy {
  private readonly logger = new Logger(DependenciesService.name);
  private readonly pool?: Pool;
  private readonly storage = new PartyObjectStorage(
    resolve(process.env.PARTY_MEDIA_DIR ?? '.party-media'),
  );
  private inFlight?: Promise<Readiness>;

  constructor() {
    const { POSTGRES_HOST, POSTGRES_DB, POSTGRES_USER, POSTGRES_PASSWORD } = process.env;
    if (POSTGRES_HOST && POSTGRES_DB && POSTGRES_USER && POSTGRES_PASSWORD) {
      this.pool = new Pool({
        host: POSTGRES_HOST,
        port: Number(process.env.POSTGRES_PORT ?? 5432),
        database: POSTGRES_DB,
        user: POSTGRES_USER,
        password: POSTGRES_PASSWORD,
        max: 5,
        connectionTimeoutMillis: 1500,
        query_timeout: 1500,
        statement_timeout: 1500,
      });
      this.pool.on('error', () => this.logger.warn('PostgreSQL idle connection failed'));
    }
  }

  check(): Promise<Readiness> {
    this.inFlight ??= this.checkDependencies().finally(() => {
      this.inFlight = undefined;
    });
    return this.inFlight;
  }

  private async checkDependencies(): Promise<Readiness> {
    const [postgres, redis, storage, worker] = await Promise.all([
      this.checkPostgres(),
      this.checkRedis(),
      this.checkStorage(),
      this.checkWorker(),
    ]);
    const checks = { postgres, redis, storage, worker };
    return {
      status: Object.values(checks).every((status) => status !== 'down') ? 'ok' : 'unavailable',
      checks,
    };
  }

  private async checkPostgres(): Promise<DependencyStatus> {
    if (!this.pool) return 'down';
    try {
      await this.pool.query('SELECT 1');
      return 'up';
    } catch {
      return 'down';
    }
  }

  private async checkRedis(): Promise<DependencyStatus> {
    const { REDIS_HOST, REDIS_PASSWORD } = process.env;
    if (!REDIS_HOST || !REDIS_PASSWORD) return 'down';

    const client = new Redis({
      host: REDIS_HOST,
      port: Number(process.env.REDIS_PORT ?? 6379),
      password: REDIS_PASSWORD,
      lazyConnect: true,
      enableOfflineQueue: false,
      enableReadyCheck: false,
      connectTimeout: 1500,
      commandTimeout: 1500,
      socketTimeout: 3000,
      retryStrategy: () => null,
      maxRetriesPerRequest: 0,
    });

    try {
      await client.connect();
      return (await client.ping()) === 'PONG' ? 'up' : 'down';
    } catch {
      return 'down';
    } finally {
      client.disconnect();
    }
  }

  private async checkStorage(): Promise<DependencyStatus> {
    return (await this.storage.healthy()) ? 'up' : 'down';
  }

  private async checkWorker(): Promise<DependencyStatus | 'disabled'> {
    if (process.env.PARTY_MEDIA_WORKER_MODE !== 'external') return 'disabled';
    const url = process.env.PARTY_MEDIA_WORKER_URL;
    if (!url) return 'down';
    try {
      const response = await fetch(new URL('/health/ready', url), {
        signal: AbortSignal.timeout(4500),
        redirect: 'error',
      });
      await response.body?.cancel();
      return response.ok ? 'up' : 'down';
    } catch {
      return 'down';
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.inFlight;
    this.storage.destroy();
    await this.pool?.end();
  }
}
