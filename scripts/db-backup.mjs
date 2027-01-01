import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { access, mkdir, stat } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { compose } from './ops-helpers.mjs';

const [action, mode, filename] = process.argv.slice(2);
assert(['backup', 'rehearse'].includes(action), 'Use backup or rehearse.');
assert(['dev', 'prod'].includes(mode), 'Use dev or prod.');
assert(filename, 'Supply an absolute or relative dump filename.');
assert(action !== 'rehearse' || mode === 'dev', 'Restore rehearsal is development-only.');
const local = resolve(filename);
const id = randomUUID().replaceAll('-', '');
const remote = `/tmp/mahoura-${id}.dump`;
const scratchDb = `mahoura_restore_${id}`;
let created = false;

function postgres(script, ...args) {
  return compose(mode, ['exec', '-T', 'postgres', 'sh', '-ec', script, 'sh', ...args]);
}

async function hash(file) {
  const sha = createHash('sha256');
  for await (const chunk of createReadStream(file)) sha.update(chunk);
  return sha.digest('hex');
}

try {
  if (action === 'backup') {
    // Refuse to overwrite an existing backup.
    assert.equal(
      await access(local).then(
        () => true,
        () => false,
      ),
      false,
      'Destination already exists.',
    );
    await mkdir(dirname(local), { recursive: true });
    postgres(
      'export PGPASSWORD="$APP_DB_PASSWORD"; umask 077; exec pg_dump -h 127.0.0.1 -U "$APP_DB_USER" -d "$POSTGRES_DB" -Fc --no-owner --no-acl -f "$1"',
      remote,
    );
    postgres('pg_restore --list "$1" >/dev/null', remote);
    compose(mode, ['cp', `postgres:${remote}`, local]);
    assert((await stat(local)).size > 0, 'Backup is empty.');
    console.log(`Database backup: ${local}\nSHA256: ${await hash(local)}`);
  } else {
    assert((await stat(local)).isFile(), 'Backup file is missing.');
    compose(mode, ['cp', local, `postgres:${remote}`]);
    postgres(
      'export PGPASSWORD="$POSTGRES_PASSWORD"; exec createdb -h 127.0.0.1 -U "$POSTGRES_USER" "$1"',
      scratchDb,
    );
    created = true;
    postgres(
      'export PGPASSWORD="$POSTGRES_PASSWORD"; exec pg_restore -h 127.0.0.1 -U "$POSTGRES_USER" --exit-on-error --no-owner --no-acl -d "$1" "$2"',
      scratchDb,
      remote,
    );
    const result = postgres(
      'export PGPASSWORD="$POSTGRES_PASSWORD"; exec psql -h 127.0.0.1 -U "$POSTGRES_USER" -d "$1" -v ON_ERROR_STOP=1 -Atc "SELECT count(*) FROM party_schema_migrations WHERE version=1; SELECT to_regclass(\'public.party_rooms\') IS NOT NULL;"',
      scratchDb,
    );
    assert.deepEqual(result.split(/\r?\n/), ['1', 't']);
    console.log(
      'Isolated database restore rehearsal passed; application database was not modified.',
    );
  }
} finally {
  try {
    if (created)
      postgres(
        'export PGPASSWORD="$POSTGRES_PASSWORD"; exec dropdb -h 127.0.0.1 -U "$POSTGRES_USER" --if-exists "$1"',
        scratchDb,
      );
  } finally {
    postgres('rm -f -- "$1"', remote);
  }
}
