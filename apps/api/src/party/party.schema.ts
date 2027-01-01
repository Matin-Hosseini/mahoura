import type { PoolClient } from 'pg';

// Version 1 is the frozen, idempotent baseline for both fresh and existing databases.
export const PARTY_SCHEMA = `
CREATE TABLE IF NOT EXISTS party_rooms (
  id uuid PRIMARY KEY,
  host_hash text NOT NULL,
  guest_hash text NOT NULL,
  host_name text NOT NULL,
  guest_name text,
  guest_session_hash text,
  expires_at timestamptz NOT NULL,
  revision integer NOT NULL DEFAULT 0,
  playback_revision integer NOT NULL DEFAULT 0,
  video_name text,
  video_type text,
  video_fingerprint text,
  video_conversion text,
  video_version integer NOT NULL DEFAULT 0,
  video_completed boolean NOT NULL DEFAULT false,
  video_size bigint NOT NULL DEFAULT 0,
  uploaded bigint NOT NULL DEFAULT 0,
  playing boolean NOT NULL DEFAULT false,
  position double precision NOT NULL DEFAULT 0,
  changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  max_participants integer NOT NULL DEFAULT 8,
  CHECK (uploaded >= 0 AND uploaded <= video_size),
  CHECK (max_participants BETWEEN 2 AND 8)
);
-- Idempotent migrations for existing development and production databases.
ALTER TABLE party_rooms ADD COLUMN IF NOT EXISTS room_locked boolean NOT NULL DEFAULT false;
ALTER TABLE party_rooms ADD COLUMN IF NOT EXISTS upload_pending boolean NOT NULL DEFAULT false;
ALTER TABLE party_rooms ADD COLUMN IF NOT EXISTS auto_next boolean NOT NULL DEFAULT true;
ALTER TABLE party_rooms ADD COLUMN IF NOT EXISTS video_duration double precision;
ALTER TABLE party_rooms ADD COLUMN IF NOT EXISTS duration_checked boolean NOT NULL DEFAULT false;
ALTER TABLE party_rooms ADD COLUMN IF NOT EXISTS buffering_ids uuid[] NOT NULL DEFAULT '{}';
ALTER TABLE party_rooms ADD COLUMN IF NOT EXISTS buffer_again_at timestamptz;
ALTER TABLE party_rooms ADD COLUMN IF NOT EXISTS video_conversion text;
ALTER TABLE party_rooms ADD COLUMN IF NOT EXISTS hls_status text;
ALTER TABLE party_rooms ADD COLUMN IF NOT EXISTS hls_version integer;
ALTER TABLE party_rooms ADD COLUMN IF NOT EXISTS video_version integer NOT NULL DEFAULT 0;
ALTER TABLE party_rooms ADD COLUMN IF NOT EXISTS video_completed boolean NOT NULL DEFAULT false;
ALTER TABLE party_rooms ADD COLUMN IF NOT EXISTS active_media_id uuid;
ALTER TABLE party_rooms ADD COLUMN IF NOT EXISTS playback_revision integer NOT NULL DEFAULT 0;
ALTER TABLE party_rooms ADD COLUMN IF NOT EXISTS max_participants integer NOT NULL DEFAULT 8;
DO $$ BEGIN
  ALTER TABLE party_rooms ADD CONSTRAINT party_rooms_max_participants_check
    CHECK (max_participants BETWEEN 2 AND 8);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS party_participants (
  id uuid PRIMARY KEY,
  room_id uuid NOT NULL REFERENCES party_rooms(id) ON DELETE CASCADE,
  token_hash text NOT NULL,
  name text NOT NULL,
  role text NOT NULL CHECK (role IN ('owner', 'moderator', 'participant')),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'left', 'kicked')),
  joined_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  last_seen_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  left_at timestamptz,
  UNIQUE (room_id, token_hash)
);
ALTER TABLE party_participants ADD COLUMN IF NOT EXISTS allow_microphone boolean NOT NULL DEFAULT true;
ALTER TABLE party_participants ADD COLUMN IF NOT EXISTS allow_camera boolean NOT NULL DEFAULT true;
ALTER TABLE party_participants ADD COLUMN IF NOT EXISTS allow_screen_share boolean NOT NULL DEFAULT true;
CREATE INDEX IF NOT EXISTS party_participants_active
  ON party_participants (room_id, joined_at) WHERE status = 'active';
CREATE UNIQUE INDEX IF NOT EXISTS party_participants_one_active_owner
  ON party_participants (room_id) WHERE role = 'owner' AND status = 'active';

-- Backfill existing two-person rooms without invalidating their current cookies.
INSERT INTO party_participants (id, room_id, token_hash, name, role, status)
SELECT gen_random_uuid(), id, host_hash, host_name, 'owner', 'active'
FROM party_rooms
ON CONFLICT (room_id, token_hash) DO NOTHING;
INSERT INTO party_participants (id, room_id, token_hash, name, role, status)
SELECT gen_random_uuid(), id, guest_session_hash, coalesce(guest_name, 'Guest'), 'participant', 'active'
FROM party_rooms
WHERE guest_session_hash IS NOT NULL
ON CONFLICT (room_id, token_hash) DO NOTHING;

CREATE TABLE IF NOT EXISTS party_invites (
  id uuid PRIMARY KEY,
  room_id uuid NOT NULL REFERENCES party_rooms(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  role text NOT NULL DEFAULT 'participant' CHECK (role IN ('moderator', 'participant')),
  max_uses smallint NOT NULL CHECK (max_uses BETWEEN 1 AND 7),
  uses smallint NOT NULL DEFAULT 0 CHECK (uses BETWEEN 0 AND max_uses),
  expires_at timestamptz NOT NULL,
  created_by uuid REFERENCES party_participants(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  revoked_at timestamptz
);
CREATE INDEX IF NOT EXISTS party_invites_room ON party_invites (room_id, created_at DESC);
ALTER TABLE party_participants ADD COLUMN IF NOT EXISTS joined_via_invite_id uuid
  REFERENCES party_invites(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS party_participants_invite ON party_participants (joined_via_invite_id);
-- Preserve the original invitation for existing rooms as a one-time invitation.
INSERT INTO party_invites (id, room_id, token_hash, role, max_uses, uses, expires_at, created_by)
SELECT gen_random_uuid(), r.id, r.guest_hash, 'participant', 1,
       CASE WHEN r.guest_name IS NULL THEN 0 ELSE 1 END,
       r.expires_at, p.id
FROM party_rooms r
JOIN party_participants p ON p.room_id = r.id AND p.role = 'owner' AND p.status = 'active'
ON CONFLICT (token_hash) DO NOTHING;

CREATE TABLE IF NOT EXISTS party_moderation_log (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  room_id uuid NOT NULL REFERENCES party_rooms(id) ON DELETE CASCADE,
  actor_id uuid NOT NULL,
  actor_name text NOT NULL,
  target_id uuid,
  target_name text,
  action text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS party_moderation_log_room ON party_moderation_log (room_id,id DESC);

CREATE TABLE IF NOT EXISTS party_queue (
  id uuid PRIMARY KEY,
  room_id uuid NOT NULL REFERENCES party_rooms(id) ON DELETE CASCADE,
  ordinal bigint GENERATED BY DEFAULT AS IDENTITY,
  name text NOT NULL,
  type text NOT NULL,
  fingerprint text NOT NULL,
  size bigint NOT NULL,
  uploaded bigint NOT NULL DEFAULT 0,
  CHECK (uploaded >= 0 AND uploaded <= size)
);
ALTER TABLE party_queue ADD COLUMN IF NOT EXISTS upload_pending boolean NOT NULL DEFAULT false;
ALTER TABLE party_queue ADD COLUMN IF NOT EXISTS duration double precision;
ALTER TABLE party_queue ADD COLUMN IF NOT EXISTS duration_checked boolean NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS party_queue_order ON party_queue (room_id, ordinal);
CREATE INDEX IF NOT EXISTS party_rooms_expiry ON party_rooms (expires_at);
CREATE TABLE IF NOT EXISTS party_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  room_id uuid NOT NULL REFERENCES party_rooms(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('host', 'guest')),
  kind text NOT NULL CHECK (kind IN ('chat', 'reaction')),
  content text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE party_events ADD COLUMN IF NOT EXISTS participant_id uuid REFERENCES party_participants(id) ON DELETE SET NULL;
ALTER TABLE party_events ADD COLUMN IF NOT EXISTS participant_name text;
CREATE INDEX IF NOT EXISTS party_events_room ON party_events (room_id, kind, id DESC);
CREATE INDEX IF NOT EXISTS party_events_participant_rate ON party_events (room_id, participant_id, kind, created_at DESC);
CREATE TABLE IF NOT EXISTS party_object_deletions (
  object_key text PRIMARY KEY,
  is_prefix boolean NOT NULL,
  queued_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
`;

const migrations = [{ version: 1, sql: PARTY_SCHEMA }] as const;

// Caller must hold the schema advisory transaction lock. Record a version only
// after its SQL succeeds; PostgreSQL rolls back both on any failure.
export async function migratePartySchema(client: PoolClient): Promise<void> {
  await client.query(`
    CREATE TABLE IF NOT EXISTS party_schema_migrations (
      version integer PRIMARY KEY CHECK (version > 0),
      applied_at timestamptz NOT NULL DEFAULT clock_timestamp()
    )
  `);
  const result = await client.query<{ version: number }>(
    'SELECT version FROM party_schema_migrations ORDER BY version',
  );
  const applied = new Set(result.rows.map((row) => row.version));
  for (const migration of migrations) {
    if (applied.has(migration.version)) continue;
    await client.query(migration.sql);
    await client.query('INSERT INTO party_schema_migrations(version) VALUES($1)', [
      migration.version,
    ]);
  }
}
