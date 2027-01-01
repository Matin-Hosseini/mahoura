import type { PoolClient } from 'pg';
import { migratePartySchema, PARTY_SCHEMA } from './party.schema';

describe('party schema migrations', () => {
  it('applies the legacy baseline before recording its version', async () => {
    const query = jest.fn().mockResolvedValue({ rows: [] });
    await migratePartySchema({ query } as unknown as PoolClient);
    expect(query).toHaveBeenNthCalledWith(3, PARTY_SCHEMA);
    expect(query).toHaveBeenNthCalledWith(
      4,
      'INSERT INTO party_schema_migrations(version) VALUES($1)',
      [1],
    );
  });

  it('does not re-run the baseline when it was already applied', async () => {
    const query = jest
      .fn()
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ version: 1 }] });
    await migratePartySchema({ query } as unknown as PoolClient);
    expect(query).toHaveBeenCalledTimes(2);
  });

  it('never records a failed migration as applied', async () => {
    const query = jest
      .fn()
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] })
      .mockRejectedValueOnce(new Error('DDL failed'));
    await expect(migratePartySchema({ query } as unknown as PoolClient)).rejects.toThrow(
      'DDL failed',
    );
    expect(query).toHaveBeenCalledTimes(3);
  });
});
