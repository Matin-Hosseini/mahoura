# Phase 1 — Stability and correctness

This phase hardens the existing two-person implementation. It does not introduce group rooms, an SFU, Redis fanout, Object Storage or a multi-instance deployment.

## Changes

- WebRTC now owns its lifecycle independently of the room's SSE connection. A transient SSE reconnect no longer remounts `CallPanel`, closes the peer connection or releases camera/microphone tracks. The call client continues signaling while the room event stream recovers.
- The call signaling client uses bounded exponential retry with jitter, requests ICE restart after a failed/disconnected path, and lets the host renegotiate an ICE-restart offer. A guest can request that restart through the authenticated signaling exchange.
- TURN supports Coturn REST API credentials generated with HMAC-SHA1. The username is scoped to the room and call session and expires after `PARTY_CALL_TURN_TTL_SECONDS`. A shared secret of at least 32 characters is required. Static username/password configuration remains as a compatibility fallback.
- SSE streams send a comment heartbeat every 15 seconds and no longer force a reconnect every 120 seconds. Snapshot reads use a repeatable-read, read-only transaction rather than locking the room row on every poll.
- Playback has an independent `playback_revision`. A command must provide `expectedPlaybackRevision`; a stale concurrent command gets HTTP 409 and the browser refreshes the authoritative state.
- Active video `GET`/`HEAD` and chunk `PUT` requests must include the current `v` query parameter. This prevents unversioned media requests from accidentally reading or writing a replacement film.
- Docker development commands are exposed as `pnpm docker:dev:*` scripts.

## Git Flow

Create the feature branch from the latest `develop`:

```powershell
git switch develop
git pull --ff-only origin develop
git switch -c feature/phase-1-stabilization
```

Suggested logical commits:

```powershell
git add apps/api/src/party/party.call.ts apps/api/src/party/party.controller.ts apps/api/src/party/party.protocol.ts apps/api/src/party/party.schema.ts apps/api/src/party/party.service.ts apps/web/components/party/call-client.ts apps/web/components/party/call-panel.tsx apps/web/components/party/protocol.ts apps/web/components/party/watch-room.tsx compose.dev.yaml compose.prod.yaml
git commit -m "fix(stability): harden realtime and playback flows"

git add apps/api/src/party/*.spec.ts apps/web/components/party/*.test.ts* scripts/party-smoke.mjs
git commit -m "test(stability): cover ICE recovery and playback conflicts"

git add package.json README.md docs/docker.md docs/watch-party.md docs/development.md docs/phase-1-stabilization.md docker/coturn/turnserver.conf.example
git commit -m "docs(dev): add phase one operations and TURN setup"

git push -u origin feature/phase-1-stabilization
```

Review staged files before each commit. Git ignores unchanged files in these add commands. Do not commit generated `.env.dev` or `.env.prod` files.

## Development Docker workflow

```powershell
pnpm docker:env
pnpm docker:dev:up
pnpm docker:dev:watch
```

Run `pnpm docker:dev:watch` in a separate terminal. It keeps Compose Watch active and synchronizes the configured source paths. If a dependency manifest, lockfile, Dockerfile or Compose configuration changes, rebuild/recreate the stack:

```powershell
pnpm docker:dev:build
pnpm docker:dev:up
```

Useful commands:

```powershell
pnpm docker:dev:logs
pnpm docker:dev:smoke
pnpm party:smoke dev
pnpm party:smoke dev --mkv
pnpm docker:dev:down
```

`docker:dev:down` preserves named volumes. Do not use `down -v` unless you intend to delete local databases, Redis data and uploaded media.

## Verification

Run from the repository root with the pinned Node.js and pnpm versions:

```powershell
pnpm format:check
pnpm lint
pnpm check-types
pnpm test
pnpm test:e2e:api
pnpm build
pnpm verify
pnpm docker:dev:smoke
pnpm party:smoke dev --mkv
```

Then perform the real-browser acceptance checks in `docs/watch-party.md` using two browser profiles and, for TURN, at least one network where direct ICE connectivity is restricted. To force the relay path for diagnosis, set `PARTY_CALL_ICE_TRANSPORT_POLICY=relay`, recreate the API container, verify the call, then restore `all`.

## Remaining limitations

- Calls are still two-party P2P. The signaling `PartyCall` map is process-local and does not support multiple API instances.
- TURN is not bundled. The example config is not a running or publicly reachable TURN service.
- This phase does not make the password-free private MVP safe for public exposure.
- Playback remains time-based with periodic drift correction, not frame-accurate or buffer-coordinated.
