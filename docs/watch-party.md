# Watch party — first vertical slice

## Run and create a room

```powershell
pnpm docker:env
pnpm docker:dev:up
# Optional, run in a second terminal to sync source changes automatically:
pnpm docker:dev:watch
```

Open http://localhost:3000. Enter your name and click **Create a room**. No account or host access code is required. Send the invitation link to your guest, who only needs to enter a name. Room access is still protected by the invite and automatic session cookies. Anyone who can reach the application can create a room, so use localhost or a private network limited to the two participants. Do not expose this version publicly. Existing host access code entries in `.env.dev` or `.env.prod` are ignored; keep your database and Redis credentials unchanged.

1. Create a room and choose an MP4 (recommended H.264 + AAC) browser-compatible WebM, or MKV, up to 5 GiB. Upload completes before playback. MKV is automatically converted on the API server before playback. The guest can join while the upload is in progress.
2. Copy the invitation link to a second browser profile or private browsing window. Enter a guest name. The invite is redeemed once, then the guest has a separate HttpOnly cookie. A reload in that profile preserves the session until room expiry. If that cookie is lost, create a new room; there is no account recovery yet. Do not share the invite publicly.
3. Press **Enable playback / sound** on either device if the browser blocks audio/video autoplay. The custom player has play/pause, 10-second jumps, a buffered timeline, seek-on-release, local volume/mute and fullscreen. Both participants can play, pause, seek, jump and select a ready queued film. Shared playback commands carry both the current film version and an independent playback revision. A stale concurrent command receives HTTP 409 instead of silently overwriting a newer command; the client refreshes the authoritative state. Automatic advance rechecks that the film is still completed, so it cannot replace a film that was already replayed. Focus the player and use Space/K, Left/Right, M, C and F for shortcuts. Both players follow the server timeline, with periodic drift correction. Both can chat and send reactions. The chat shows a live typing indicator while the other person is composing. Use **Add films** under Up next to upload several upcoming films while the current one plays. If no film is active, the first uploaded item is loaded while the rest continue uploading. The host can move items up/down and remove them; either participant can load a fully uploaded film after confirming replacement of an unfinished film. By default, when the host player reports the current film has ended, the first fully uploaded item is loaded if it is at the head of the queue; the next film starts paused at zero. Turn off automatic loading to replay or choose the next film manually. If the head is still uploading, resume its upload or choose a ready item. MKV is prepared on activation. The queue survives refresh and API restart, and chat and the guest session survive switching films. Previous films are removed when replaced. Volume, mute, fullscreen, subtitles, player settings and ambient lighting are local to each device. Toggle Ambient lighting in the player toolbar. Its preference is saved in browser storage when available. It paints a low-resolution copy of the current decoded frame behind the player at most about six times per second while playing, stops polling when paused, buffering, fullscreen hides the glow or the tab is hidden, and respects reduced-motion preferences. No additional video stream or API request is made.
4. **End room** immediately revokes new access and removes all active and queued films and chat. Rooms expire 24 hours after creation; expired data is cleaned every five minutes and before room creation. Active transfers may finish until their existing HTTP request closes.

## Data and architecture

- PostgreSQL stores the two session hashes, one-use invitation hash, room metadata, an overall room revision and a separate `playback_revision`, the most recent 100 chat messages and 20 reactions. Reactions are shown for five seconds. The version-1 tables are created lazily in an advisory-locked transaction using the existing application role; no reset of existing PostgreSQL volumes is needed. Idempotent migrations add conversion status, video generations, completion state, the playback revision and a persistent ordered `party_queue` table without deleting existing data.
- HTTP commands are authenticated with a per-room HttpOnly, SameSite=Strict cookie. Only the host can upload, reorder or remove queued items, and end a room. Both authenticated roles can control playback and load ready queued films, chat and react. Media GET/HEAD and active-video chunk uploads require the current video version. Playback commands require both the current video version and the expected playback revision; stale commands receive HTTP 409. The guest invite is in a URL fragment rather than a request URL. Access tokens are random and stored hashed, except for the host-derived invite returned to the authenticated host before redemption.
- SSE pushes snapshots after state changes and periodically every two seconds to heal missed events. It sends a lightweight comment heartbeat every 15 seconds and no longer forces a two-minute reconnect. Snapshot reads use a repeatable-read, read-only transaction rather than locking the room row, so polling does not block playback writes. Typing status is ephemeral in API memory, expires automatically after four seconds without refresh, and is never written to chat history or PostgreSQL. The server stores time and position; clients estimate elapsed time with a monotonic clock and correct significant drift. Redis distributes room notifications across API instances. See [Phase 4 — Group playback](phase-4-playback-sync.md) for bounded group buffering, drift correction and reconnect behavior. The UI uses React Icons (Lucide); the API image includes FFmpeg.
- Browser uploads are limited to 4 MiB chunks. The first container header is checked. MP4 and WebM are served unchanged; MKV is converted by FFmpeg to H.264/AAC MP4 after upload. One conversion runs at a time; the UI reports preparation and failure separately. The first video and first audio stream are used; alternate tracks, embedded subtitles and HDR tone mapping are not supported. An interrupted conversion can restart when the room is reopened. Offset updates use PostgreSQL row locks and fsync before commit. If interrupted, select the same file to resume. A hash of the first/last 64 KiB is an identity hint, not a full-file integrity checksum. A completed upload can be replaced by the host after playback reaches the end. Each replacement increments a video version so both browsers reload the new media; the previous source and converted copy are removed before the next upload begins. A failed MKV can also be replaced without ending the room. Old versioned video URLs and upload/playback commands cannot target the new film. Only one film is active in a room at a time. Queued uploads are stored as independent files and have persistent progress and order. Promotion transfers the file reference into the active room and increments the video version without copying a large file. The queue and the current film share the storage quota. A queued MKV reserves conversion space but is converted only when activated.
- Express serves the protected file with HTTP byte-range support, so seeking does not require the entire video in RAM. Next.js streams the media/SSE responses through the same origin; the browser never needs direct API, PostgreSQL or Redis access.
- Docker stores files under `/var/lib/mahoura/media` in `mahoura-dev_media_data` and `mahoura-prod_media_data`, mounted only into their API services. The volumes are separate from source and compiler output. They survive ordinary `down` and container recreation. Do not use `down -v` unless you intend to delete data.
- Per environment: up to 12 active rooms, 5 GiB per video, 15 GiB total reserved video space (active and queued combined), including an extra 5 GiB reservation per MKV for its converted copy. Up to 20 queued items per room, subject to this shared storage cap. The active source, any converted copy, and queued files are deleted when the room is cleaned up. Ensure enough disk space. Chat and reaction writes are limited to one every 500 ms per role and kind. This is a private MVP, not an internet-scale service. A public deployment needs stronger rate limits, monitoring, HTTPS, explicit secrets/backup policy and deployment review.

## Remote access

`localhost` links work only on the current device. For a first private remote test, use an HTTPS reverse proxy accessible to both people, for example Tailscale Serve on the host with both devices authorized in the tailnet. On Windows run `tailscale serve --bg 3000` from an elevated terminal after configuring the tailnet and HTTPS. Open the **HTTPS URL printed by Serve** on the host before creating the room; the copied invite uses that same origin. Do not expose the database, Redis or NestJS ports. The guest needs Tailscale and permission to access the host service. For a private production-mode deployment, use an HTTPS endpoint restricted to the two participants and point it only at the web service. Public deployment is not supported by this password-free MVP. Proxy streaming responses without buffering and support Range/206; allow uploads of at least 4 MiB per request. A reverse proxy must preserve the public host/protocol and only set trusted forwarded headers. The host machine and Docker must stay running; bandwidth, device codec support and browser autoplay restrictions affect playback. Use media you have permission to share.

## Acceptance tests

```powershell
pnpm verify
node scripts/docker-smoke.mjs dev
pnpm party:smoke dev --mkv
```

The party smoke test creates a temporary host and guest through Next.js without a password, checks private authorization and one-use invitations, chunk offset/resume and byte ranges, observes typing/shared play/pause/seek/chat/reaction over SSE, marks the first film complete, uploads a second film into the same room and verifies its new version, then exercises queued upload/resume, guest authorization, order changes, removal, promotion and byte-range playback before removing the room. The original MP4 transport test uses synthetic binary bytes. The optional `--mkv` test uploads a real tiny synthetic VP9/Opus MKV, checks queued MKV promotion, conversion to MP4 and byte ranges, and verifies that a corrupt MKV fails instead of becoming playable. CI runs it for both environments; production runtime remains to be verified locally.

Manual browser acceptance (two separate profiles/devices, real short MP4): play, pause, seek and 10-second jumps from each participant; verify local-only mute, fullscreen and ambient lighting (including refresh, pause and switching films); check both participants; upload and reorder two upcoming films, reload the guest, and verify automatic loading preserves the chat; send chat and reactions both ways; refresh the guest and verify its session and position; try the already-redeemed invite in a third profile; restart the API and verify the movie still plays and chat remains; end the room and verify protected media is no longer available. A browser interaction may be required once to enable playback. Fullscreen availability and programmatic volume depend on the browser/device; use the browser's fullscreen command if the player cannot request it. Playback speed stays at 1× to preserve shared synchronization. Test remote access separately. An opt-in browser test with a tiny synthetic WebM is also included. Once Playwright Chromium is installed, run `pnpm --filter web exec playwright test` from the repository root with Development running. The CI browser job remains deferred until browser installation is reliable. If Next.js rejects development assets behind your private proxy, add only that proxy hostname to `allowedDevOrigins` in `apps/web/next.config.js` and restart the web container; do not allow arbitrary origins.

## Group voice, video and screen sharing

The Live Lounge uses a LiveKit Selective Forwarding Unit (SFU). Each room has one
server-side LiveKit room with the same participant capacity as its Watch Party room.
Browsers publish microphone, camera and optional screen-share tracks to the SFU; the SFU
forwards subscribed tracks to the other participants. Media does not pass through NestJS,
PostgreSQL or Redis. Chat, reactions, typing, room membership and synchronized playback
continue to use the existing application API and SSE channel.

The lounge connects automatically after an authenticated room snapshot is loaded, but it
does not request device permissions automatically. Participants explicitly enable their
microphone, camera or screen share. Leaving the lounge disconnects media only; it does not
remove the participant from the Watch Party. Leaving the Watch Party or being removed from
the room also disconnects that participant from LiveKit. Local camera preview is mirrored
and muted. Screen sharing is published as a separate media tile.

LiveKit access tokens are minted by the NestJS API only after validating the existing
HttpOnly room-session cookie and active participant row. Tokens carry a stable participant
identity, role metadata, room-scoped grants and a short expiry (60 seconds by default).
The API secret is never returned to the browser. The LiveKit room is created with the
database room's `maxParticipants` limit. The API also removes participants from LiveKit
when they leave, are kicked, or their membership lease expires, and deletes the media room
when the Watch Party closes or expires. LiveKit Cloud can revoke previously issued tokens
during removal. Self-hosted LiveKit cannot revoke them; a connected client may hold a
server-refreshed token for up to about 10 minutes after removal, so immediate revocation
requires LiveKit Cloud.

Media uses WebRTC with DTLS-SRTP transport encryption between browsers and the SFU. This
is not end-to-end encryption: the SFU terminates the media transport. Recording and
egress are not enabled. Use headphones to avoid movie audio leaking into the microphone.
Browser autoplay policy may require clicking **Enable participant audio**.

### Development media server

The development Compose stack includes a pinned, single-node LiveKit server. It is
configured for localhost development with a UDP-multiplexed media port:

- WebSocket/API: `ws://127.0.0.1:7880`
- WebRTC TCP fallback: `127.0.0.1:7881`
- WebRTC UDP mux: `127.0.0.1:7882/udp`

The development API connects to `http://livekit:7880` over the private Compose network.
The browser connects to `ws://127.0.0.1:7880`. These development credentials are public
test values and must never be reused in production.

### Production media server

Production uses an externally operated LiveKit deployment (LiveKit Cloud or a separately
deployed self-hosted SFU). Configure the API container with:

```dotenv
LIVEKIT_URL=https://your-livekit-host.example
LIVEKIT_PUBLIC_URL=wss://your-livekit-host.example
LIVEKIT_API_KEY=your-livekit-api-key
LIVEKIT_API_SECRET=use-a-long-random-secret-of-at-least-32-characters
LIVEKIT_TOKEN_TTL_SECONDS=60
```

`LIVEKIT_URL` is the server-side HTTP(S) endpoint used by the API SDK. `LIVEKIT_PUBLIC_URL`
is the browser-facing WebSocket endpoint. The API key and secret must match the LiveKit
server configuration. The public endpoint must use HTTPS/WSS in production.

A self-hosted SFU must be reachable by every participant, not only by the MaHoura web
container. Open the LiveKit signaling endpoint and its configured ICE media ports in the
server firewall. The standard self-hosted deployment uses TCP 7881 and UDP
50000–60000, or a configured UDP mux port such as 7882. Configure a public node IP or
external-IP discovery appropriate for the hosting network. TURN/TLS or TURN/UDP may also
be required for restrictive client networks.

**Tailscale Funnel only publishes the MaHoura web application; it does not forward the
LiveKit UDP media plane.** A public Watch Party URL through Funnel is not sufficient for
group calls unless the SFU has its own publicly reachable WSS and ICE endpoints. Use
LiveKit Cloud or a separately exposed LiveKit host for internet testing.

If LiveKit is not configured, Watch Party playback, chat and invitations remain available,
but the Live Lounge is disabled and the token endpoint returns HTTP 503. The regular
`pnpm party:smoke dev` test verifies authenticated, short-lived SFU token issuance and
room capacity configuration; it does not replace a real browser/media acceptance test.
