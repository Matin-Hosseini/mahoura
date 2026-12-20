# Phase 8.2 — Private object storage

The API can store finished media in an S3-compatible bucket. Docker development and
production templates provision MinIO on the internal data network. The browser continues
to use the existing authenticated party video and HLS routes. No bucket credentials,
public object links or presigned bearer links are sent to the browser.

## Install and start

```powershell
pnpm --filter api add @aws-sdk/client-s3 @aws-sdk/lib-storage --save-exact
pnpm docker:env
docker build -t mahoura-minio:community-2025-10-15 docker/minio
docker compose --env-file .env.dev -f compose.dev.yaml up -d --build --wait --wait-timeout 300 web api
```

The environment script appends separate MinIO administrator and application passwords
to existing environment files without rotating PostgreSQL or Redis credentials. The
initializer creates a private bucket and a scoped application user. Development exposes
only the administration console at http://127.0.0.1:9001, not the S3 API port. Log in
with user `mahoura-admin` and the matching root password from the local environment file.
Production exposes neither MinIO port. Never commit or share the generated passwords.

The Compose file uses a locally built community MinIO image containing the pinned
server and client source releases. Build it once before starting Compose; the old
public registry images are no longer relied upon. Review license and security
maintenance before production deployment; `MINIO_IMAGE` can select an approved image.

## Storage lifecycle

- Existing 4 MiB resumable HTTP chunks are written to the API staging volume. The final
  chunk transfers the complete file through the AWS SDK multipart uploader (8 MiB parts,
  two concurrent parts) before acknowledging completion. The final request may therefore
  take longer than other chunks. Incomplete uploads still need the persistent staging volume.
- Completed uploads are removed from local staging only after the database commits.
  Queued films keep the same object key when promoted, avoiding redundant copies.
- FFmpeg downloads a seekable temporary input from S3 and removes it on completion.
  Converted MP4 and all HLS renditions are published before being marked ready. Local
  converted/HLS outputs are retained as a compatibility cache and to preserve the
  existing disk-based HLS quota; keep sufficient local and object storage capacity.
- Existing ready local assets are migrated lazily after authorization on first access.
  Old MKV originals which are never requested are not bulk migrated. Do not remove the
  old media volume until all required legacy files are verified in object storage.
- Each request checks current room membership and film version before returning
  a private S3 stream. Standard single byte ranges, HEAD and 416 are preserved.
  Multiple ranges are intentionally served as a complete representation.
- Removing queued films, replacing a film and expiring rooms enqueue object deletion
  in PostgreSQL in the same transaction. The existing cleanup sweep retries failed
  deletions. A large backlog may require multiple sweeps. The new bucket is unversioned;
  external buckets with versioning enabled require their own version lifecycle policy.
- Existing room/storage limits still apply. The HLS cache is retained for quota accounting.
  Abandoned incomplete SDK uploads and local encoder scratch after a hard process kill
  require administrative lifecycle cleanup. This is not a distributed upload or
  distributed FFmpeg-worker architecture.

Host-only development without `PARTY_S3_ENDPOINT` continues to use local files.
For another S3-compatible provider, configure `PARTY_S3_ENDPOINT`, `PARTY_S3_BUCKET`,
`PARTY_S3_REGION`, `PARTY_S3_ACCESS_KEY`, and `PARTY_S3_SECRET_KEY` with an existing
private bucket and equivalent policy. Use HTTPS for remote storage.
Changing providers or disabling S3 after moving originals requires migrating objects
first; do not simply switch off the old backend.

## Verification

```powershell
pnpm --filter api test -- party.storage.spec.ts
pnpm verify
pnpm docker:dev:smoke
node scripts/object-storage-smoke.mjs dev
pnpm party:smoke dev --mkv --hls --sync-timeout
```

The dedicated object-storage smoke asserts that a new completed object exists in MinIO,
that its original local staging file is gone, that authenticated range and HEAD requests
work, that unauthenticated access fails and that closing the room removes the object.
The existing real-media smoke exercises MKV conversion and HLS through the same endpoints.

For ordinary changes, run `pnpm docker:dev:watch` in a separate terminal. This phase
introduces a dependency and changes Compose, so the first setup needs a cached build
and creation of the new services. Later source-only edits do not need a full refresh.
