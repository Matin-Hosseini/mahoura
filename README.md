# Mahoura Party

**Mahoura Party** is a private watch-party project for watching videos together from separate locations. The first watch-party feature includes private multi-participant rooms (up to 8 people), host-uploaded sequential movies, synchronized playback, live chat with typing indicators, and reactions.

The host uploads a video to the environment-specific media volume. Only authorized room members can stream it. Upload and share only media you have permission to share. See [Watch party](docs/watch-party.md) for the workflow, limits, and tests.

## Stack

- **Monorepo**: pnpm workspaces + Turborepo
- **Web**: Next.js, React, TypeScript
- **API**: NestJS, TypeScript
- **Data**: PostgreSQL 18 + Redis 8 (isolated development and production stacks)
- **Realtime**: server-sent events (SSE) + HTTP commands, PostgreSQL room state, Redis fan-out
- **Group media**: LiveKit SFU for multi-participant audio, video and screen sharing
- **Quality**: ESLint, Prettier, Husky, lint-staged, Commitlint
- **Tests**: Vitest + Testing Library (web); Jest + Supertest (API)

## Workspace

```text
apps/
  web/    Next.js web application
  api/    NestJS API
packages/
  ui/
  eslint-config/
  typescript-config/
scripts/
  snapshot.mjs
docs/
  development.md
```

## Docker-first quick start

Install Docker Desktop with Compose v2.32+ and start Docker Engine. Builds use the frozen lockfile. Generate local database and Redis credentials:

```powershell
pnpm docker:env
```

Development (first build and start):

```powershell
pnpm docker:dev:up
```

Daily development with automatic source synchronization (run in a separate terminal):

```powershell
pnpm docker:dev:watch
```

Useful development operations:

```powershell
pnpm docker:dev:build   # rebuild images after dependency / Dockerfile changes
pnpm docker:dev:up      # apply rebuilt images and start the stack
pnpm docker:dev:refresh # rebuild web/API without cache and recreate their containers
pnpm docker:dev:logs    # follow web, API and LiveKit logs
pnpm docker:dev:smoke   # container health / runtime smoke checks
pnpm party:smoke dev    # authenticated rooms, invitations, RBAC, SFU tokens and playback
pnpm party:smoke dev --sync-timeout  # also wait for a missing buffer report to expire
pnpm party:smoke dev --mkv
pnpm docker:dev:down    # stop containers; preserves database, Redis and media volumes
```

Open http://localhost:3000, enter your name and create a room. Send the invitation link to your guest. Neither person needs a password. Keep the application on localhost or a private network accessible only to invited participants.

Production-mode build (separate images, containers, credentials and volumes; may run alongside development):

```powershell
pnpm docker:prod:build
pnpm docker:prod:up
pnpm docker:prod:smoke
```

To share the production-mode app over the public internet without buying a domain or configuring router port forwarding, install and sign in to [Tailscale](https://tailscale.com/download), enable Funnel for your tailnet, then run:

```powershell
pnpm docker:prod:public
```

The command prints a public HTTPS `*.ts.net` URL. Open that URL yourself, create the room there, then send the room's **Copy invite** link to your guest. Your guest only needs a browser; they do not need Tailscale. This is a self-hosted test deployment, not a high-availability production service.

See [Docker operations](docs/docker.md) for ports, smoke checks, Tailscale setup, persistence, secrets and deployment limitations.

## Optional host-only development

Install Node.js 24, use the pnpm version specified in `package.json`, then:

```powershell
pnpm install --frozen-lockfile
pnpm dev
```

The host-only UI runs on http://localhost:3000 and the API on http://localhost:3001. Stop the Docker development stack first. Without database configuration, API liveness works but readiness returns 503. Watch parties require configured PostgreSQL and API_INTERNAL_URL; Docker is the supported end-to-end development path.

## Checks

```powershell
pnpm verify        # format + lint + types + unit + API E2E + build
pnpm test          # web and API unit tests
pnpm test:e2e:api  # NestJS HTTP E2E tests (no browser download)
pnpm test:coverage
pnpm snapshot      # ZIP source for review, in exports/
```

Browser-based E2E with Playwright is **temporarily disabled** because the browser binary could not be downloaded in the current environment. Its package may still be present, but CI does not use it.

For Git Flow, Conventional Commits, test strategy, CI details and snapshot security notes, see [Development workflow](docs/development.md).

## Multi-participant rooms and group media

MaHoura supports private watch rooms with up to 8 participants, owner/moderator/participant roles, revocable usage-limited invitations, participant management, and Redis-backed cross-instance SSE notifications. Audio, video and screen sharing use a LiveKit SFU; the application API issues short-lived room-scoped credentials and retains authority over room membership. See [Phase 2 — Multi-participant rooms](docs/phase-2-multi-participant.md) and [Phase 3 — SFU group media](docs/phase-3-group-media.md).

## Private object storage

Completed films and adaptive streams can be served from a private S3-compatible bucket.
See [Phase 8.2 — Object storage](docs/phase-8-2-object-storage.md) for MinIO setup and verification.

## Adaptive video streaming

Owners and moderators can prepare two adaptive HLS renditions of a ready film. Each viewer
can select adaptive playback or the original file independently. See
[Phase 8.1 — Adaptive video streaming](docs/phase-8-1-adaptive-streaming.md) for limits,
browser behavior and verification.

## Playback recovery

Viewers can wait together for up to ten seconds during buffering. After a network interruption, the affected player follows the latest room state automatically. See [Phase 4 — Group playback](docs/phase-4-playback-sync.md) for the protocol, limits and verification steps.

## Lounge device settings

Participants can choose a microphone, camera and supported lounge audio output, refresh device lists, and recover from device changes without affecting the movie. See [Phase 5 — Lounge device settings](docs/phase-5-call-devices.md) for browser support and verification.

## Participant audio and connection quality

Participants can adjust or locally mute individual voices and view media connection quality without affecting the movie or other listeners. See [Phase 6 — Participant audio and connection quality](docs/phase-6-participant-audio.md) for behavior and verification.

## Room moderation

Room managers can lock admission and control individual media publication permissions. Recent moderation events are visible to room managers. See [Phase 7 — Room moderation](docs/phase-7-room-moderation.md) for access rules, verification and SFU limitations.

## Advanced cinema controls

Viewers can switch local subtitle files and delay settings, choose supported native audio tracks, use Picture-in-Picture, adjust video presentation and save a personal playback bookmark. See [Phase 8 — Advanced cinema controls](docs/phase-8-cinema-controls.md) for behavior and browser limits.
