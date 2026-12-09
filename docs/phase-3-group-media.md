# Phase 3 — SFU group media

## Goal

Phase 3 replaces the previous two-peer P2P call with a Selective Forwarding Unit (SFU)
media plane. A Watch Party room can now have up to the same 8 participants in its audio,
video and screen-sharing lounge. The NestJS API remains the control plane; LiveKit handles
WebRTC signaling, ICE negotiation, media forwarding, subscriptions and reconnect behavior.

## Architecture

```mermaid
flowchart TB
  BrowserA[Browser participant A]
  BrowserB[Browser participant B]
  BrowserN[Browser participants C…H]
  Web[Next.js same-origin proxy]
  API[NestJS control plane]
  DB[(PostgreSQL)]
  Redis[(Redis SSE fan-out)]
  SFU[LiveKit SFU]

  BrowserA -->|HTTPS room API + SSE| Web
  BrowserB -->|HTTPS room API + SSE| Web
  BrowserN -->|HTTPS room API + SSE| Web
  Web --> API
  API --> DB
  API --> Redis
  BrowserA <-->|WSS + WebRTC DTLS-SRTP| SFU
  BrowserB <-->|WSS + WebRTC DTLS-SRTP| SFU
  BrowserN <-->|WSS + WebRTC DTLS-SRTP| SFU
  API -->|RoomService API| SFU
```

- **Control plane:** PostgreSQL owns room membership, participant roles, invitations,
  capacity, playback, chat and lifecycle. Redis continues to fan out room notifications
  between API instances.
- **Media plane:** LiveKit receives and forwards WebRTC tracks. Audio/video packets do not
  pass through NestJS, PostgreSQL, Redis or the Next.js proxy.
- **Browser client:** `livekit-client` manages the room connection, capture, publication,
  subscription, adaptive video and reconnection.
- **Server client:** `livekit-server-sdk` creates room-scoped access tokens and performs
  room/participant lifecycle operations. API secrets stay in NestJS.

## API contract

`POST /api/party/rooms/:id/call/token`

- Requires the existing room-scoped HttpOnly session cookie.
- Rejects missing, expired, kicked or otherwise inactive membership.
- Creates the LiveKit room on first media join with `maxParticipants` copied from the
  PostgreSQL room record.
- Returns `{ provider, url, room, identity, token, expiresAt }`.
- Uses the stable participant UUID as LiveKit identity and includes the room ID, participant
  ID and current role as token metadata/attributes.
- Grants room join, audio/video/screen publication and subscription. LiveKit data
  publication is explicitly disabled; chat remains on the existing application API.
- Response is `Cache-Control: no-store`; the raw token must not be logged or persisted.

The legacy `POST /:id/call` P2P signaling route and process-local `PartyCall` exchange have
been removed. There is no SDP/ICE offer polling in the application API after this phase.

## Room and participant lifecycle

- LiveKit room name is deterministic: `mahoura-<party-room-uuid>`.
- LiveKit room capacity is set from `party_rooms.max_participants` (2–8).
- API room membership is still authoritative. A LiveKit token cannot be minted without an
  active PostgreSQL participant session.
- Kicking a participant or using the self-leave action removes their LiveKit identity before
  committing the membership change. If the media server is unavailable, the operation fails
  closed and the database membership remains active so the action can be retried.
- The periodic stale-membership cleanup removes stale media participants before marking
  their membership as left.
- Closing or expiring a Watch Party deletes its LiveKit room.
- LiveKit rooms also have a five-minute empty timeout and a short departure grace period.

On LiveKit Cloud, participant removal also sends an explicit token-revocation cutoff,
so previously issued credentials cannot be reused to reconnect. Self-hosted LiveKit does not
provide token revocation; participant removal disconnects the active media session, but a
recently connected participant may already hold a server-refreshed token that remains valid
for up to about 10 minutes. The API uses short initial token lifetimes (60 seconds by default,
configurable from 60 to 600 seconds) to reduce this stale-token window. For environments that
require immediate revocation, use LiveKit Cloud or do not enable group media on a self-hosted
deployment. Never issue a new token to a kicked or left participant.

## Browser behavior

- Joining the lounge does not automatically request microphone or camera permissions.
- Microphone, camera and screen sharing are explicitly enabled by user action.
- Local preview is muted; remote audio is attached to browser audio elements.
- The UI displays all connected media participants and separate screen-share tiles.
- `adaptiveStream` and `dynacast` are enabled to avoid sending every video layer at full
  quality to every subscriber.
- LiveKit handles ICE restarts and reconnects. A temporary Watch Party SSE reconnect does
  not unmount the media client.
- Leaving the lounge disconnects media only. Leaving the Watch Party removes the participant
  from both the app room and the SFU.
- Recording, Egress, Ingress, SIP and end-to-end media encryption are not enabled.

## Configuration

### Development

The dev Compose stack runs the pinned `livekit/livekit-server:v1.13.11` image with a
localhost-only development key:

```text
LIVEKIT_URL=http://livekit:7880
LIVEKIT_PUBLIC_URL=ws://127.0.0.1:7880
LIVEKIT_API_KEY=devkey
LIVEKIT_API_SECRET=mahoura-dev-only-livekit-secret-2026-not-for-production
LIVEKIT_TOKEN_TTL_SECONDS=60
```

These are public local-development credentials, not production secrets. The API secret
is at least 32 characters, as required by LiveKit. The SFU config is in
`docker/livekit/dev.yaml`. Ports 7880/TCP, 7881/TCP and 7882/UDP are published on
127.0.0.1 only. The UDP mux configuration is intended for local browser testing, not remote
clients behind arbitrary NATs.

### Production

Production Compose does not bundle a LiveKit node. Use LiveKit Cloud or a separately
deployed self-hosted cluster and inject:

```dotenv
LIVEKIT_URL=https://your-livekit-host.example
LIVEKIT_PUBLIC_URL=wss://your-livekit-host.example
LIVEKIT_API_KEY=your-api-key
LIVEKIT_API_SECRET=at-least-32-random-characters-from-your-secret-manager
LIVEKIT_TOKEN_TTL_SECONDS=60
```

The API URL is the server-side HTTP(S) endpoint. The public URL is the browser-facing WSS
endpoint. In production the browser endpoint must use `wss://`.

Self-hosted deployment must advertise a reachable public node IP and expose the LiveKit
signaling and ICE ports. See the [LiveKit ports and firewall guide](https://docs.livekit.io/transport/self-hosting/ports-firewall/)
and [deployment guide](https://docs.livekit.io/transport/self-hosting/deployment/).
A production cluster should use LiveKit's supported Redis-backed multi-node configuration,
TLS termination, monitoring and capacity planning. The current Compose development service
is a single-node environment only.

Tailscale Funnel exposes the MaHoura web endpoint but does not proxy LiveKit UDP media.
It is not a complete public group-call deployment by itself.

If all four LiveKit connection variables are absent, the API starts normally and disables
the lounge. If only some are present, startup fails fast rather than silently running with a
partially configured media provider. `/health/ready` intentionally checks PostgreSQL and
Redis only; the media provider is optional to the Watch Party data plane.

## Dependencies and lockfile

Phase 3 adds:

- `livekit-server-sdk@2.20.1` to `apps/api`
- `livekit-client@2.26.2` to `apps/web`

After applying the source patch, regenerate the pnpm lockfile on the host with the pinned
pnpm version:

```powershell
pnpm install --lockfile-only --no-frozen-lockfile
pnpm install --frozen-lockfile
```

Commit the regenerated `pnpm-lock.yaml` with the phase changes. Docker Compose Watch rebuilds
the application images when workspace manifests or the lockfile changes.

## Validation

```powershell
pnpm verify
pnpm docker:dev:up
pnpm docker:dev:watch
pnpm docker:dev:smoke
pnpm party:smoke dev
pnpm party:smoke dev --mkv
```

The automated tests validate token claims, room capacity configuration, authenticated token
issuance, room creation races, participant removal, cleanup, frontend connection lifecycle
and same-origin proxy allowlisting. They do not prove real-world media quality.

Manual acceptance still requires at least three independent browser profiles/devices:

1. Join the same Watch Party from three or more browsers.
2. Enable microphone and camera from each browser and verify every participant receives
   the expected remote tracks.
3. Mute/unmute independently and verify one participant cannot mute another participant.
4. Start screen sharing, verify the separate screen tile appears, then stop sharing.
5. Switch Wi-Fi/network conditions and verify LiveKit reconnects and republishes tracks.
6. Kick a participant and verify their active media session is disconnected.
7. Leave the Watch Party and verify the participant disappears from the SFU room.
8. Verify movie playback, chat and reactions remain synchronized while media is active.

Playwright remains out of scope for the current development workflow; these browser checks
are manual until a stable browser-runner environment is available.
