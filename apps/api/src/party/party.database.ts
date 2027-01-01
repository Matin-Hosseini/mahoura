import { Logger, ServiceUnavailableException } from '@nestjs/common';
import { mkdir } from 'node:fs/promises';
import { Pool, type PoolClient } from 'pg';
import { migratePartySchema } from './party.schema';

// Owns the connection pool and transaction boundaries. No dependency on room services.
export class PartyDatabase {
  private readonly logger = new Logger(PartyDatabase.name);
  readonly pool?: Pool;
  private schema?: Promise<void>;

  constructor(private readonly directory: string) {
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
    }
  }

  async transaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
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

  async readOnlyTransaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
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

  async ready() {
    this.schema ??= this.transaction(async (client) => {
      await client.query('SELECT pg_advisory_xact_lock(820031)');
      await migratePartySchema(client);
      await mkdir(this.directory, { recursive: true, mode: 0o700 });
    }).catch((error: unknown) => {
      this.schema = undefined;
      throw error;
    });
    await this.schema;
  }

  async destroy() {
    await this.pool?.end();
  }
}
