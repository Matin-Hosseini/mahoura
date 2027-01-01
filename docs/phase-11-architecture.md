# Phase 3: architecture boundaries

This change preserves the room HTTP and SSE protocol while separating application responsibilities.

## Backend

- `PartyService` remains the Nest controller facade and room lifecycle coordinator.
- `PartyDatabase` owns the PostgreSQL pool, transaction modes and schema initialization.
- `PartyAccess` owns room/member access, role checks and membership invariants.
- `PartyEvents` owns local notifications, Redis fanout and ephemeral typing presence.
- `PartySnapshotReader` assembles a consistent repeatable-read JSON view.
- `PartyParticipants` owns invites, role changes, leave and moderation.
- `PartyPlaybackService` owns synchronized commands, completion and playlist activation.
- `PartyUploads` owns resumable upload, publication, queue edits and media access.
- `PartyMediaAssets` owns generated paths, advisory asset locks and durable deletion.
- `PartyMediaWorker` owns MKV conversion, HLS preparation and duration recovery.

Constructor dependencies are explicit. The facade composes the services and closes their resources in dependency order. Existing row-lock ordering and post-commit notifications are retained.

## Worker process

Compose dev and prod start a separate `media-worker` container using the API image build target. The API sets `PARTY_MEDIA_WORKER_MODE=external` so it does not start encoders or periodic duration probes. The worker polls durable PostgreSQL room state, publishes version-fenced outputs through the shared media volume and S3 store, and notifies the API via Redis. It exposes no HTTP port and receives no LiveKit credentials. The existing inline mode remains the default for non-Compose deployments. Run one media worker per database; global session advisory locks fence MKV and HLS encoding across worker instances, but this phase does not size or certify a multi-replica deployment.

Final upload publication and its bounded FFprobe remain in the API to preserve resumable-upload behavior. The API still needs FFmpeg tools for FFprobe. Worker job readiness is exercised through the MKV/HLS smoke flow rather than a new health endpoint. An expired or replaced asset is version-fenced before publication; an interrupted encode can be retried from persistent room state. Crash leftovers from local staging are a follow-up operational concern.

## Frontend

`WatchRoom` keeps UI composition and room interactions. `useRoomPlayback` owns snapshot acceptance, stream, clock, buffer reporting and commands. `useRoomChat` owns typing and chat state. `useRoomUploads` owns upload progress, abort and serialization. The playback command ref remains shared with queue selection to avoid races.

## Wire contracts and migrations

`packages/party-contracts/index.d.ts` is a type-only shared contract (no runtime package, build step or new dependency). The API read model explicitly serializes event dates as ISO strings, the same JSON representation as before.

`party_schema_migrations` records migration versions inside the existing advisory-locked transaction. Version 1 is the frozen idempotent legacy baseline, suitable for fresh and existing databases. Append new numbered migrations rather than modifying that baseline. For production, take a database backup before deployment. No tables or data are intentionally dropped; rollback of application code does not remove the migration ledger.

## Verification

Run the repository format, lint, type, unit, API e2e and build checks. Recreate dev web, API and media-worker images with `pnpm docker:dev:refresh`, then run Docker smoke, party smoke with MKV/HLS and object-storage smoke. Confirm two existing participants can still join, chat, sync, upload, cancel and use queue auto-next; check worker logs during encoding. Run production update only after dev verification.
