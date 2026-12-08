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
- SSE pushes snapshots after state changes and periodically every two seconds to heal missed events. It sends a lightweight comment heartbeat every 15 seconds and no longer forces a two-minute reconnect. Snapshot reads use a repeatable-read, read-only transaction rather than locking the room row, so polling does not block playback writes. Typing status is ephemeral in API memory, expires automatically after four seconds without refresh, and is never written to chat history or PostgreSQL. The server stores time and position; clients estimate elapsed time with a monotonic clock and correct significant drift. This is not frame-perfect or buffer-coordinated playback. It is intentionally single-instance for now; Redis is still available for future distributed fanout. The UI uses React Icons (Lucide); the API image includes FFmpeg.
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

## Private voice and video lounge

The Live Lounge is present as soon as a participant enters the room. Signaling starts
automatically after the authenticated room snapshot loads and is independent of the SSE
room-event connection; there is no separate **Start call** or
**Join call** action. Both participants can see their own and their partner's media tiles
and can independently turn their microphone and camera on or off. Device permission is
requested only after the participant selects the corresponding control. Turning a device
off releases that capture track. Local camera preview is mirrored and muted. **Partner audio**
silences only the remote call audio; movie volume and synchronized playback remain independent.

Calls are browser-to-browser WebRTC (encrypted DTLS-SRTP); the authenticated room API relays
SDP and ICE signaling in memory only. The call client has its own signaling/retry lifecycle:
a temporary SSE room-event disconnect does not unmount the call or stop local devices. The
host can initiate an ICE restart, and a guest can request one when its peer connection fails.
There is no recording or media storage for calls.
Both browsers need HTTPS or localhost, permission for the chosen devices, and a working ICE
route. Use headphones to avoid film audio leaking into the microphone. Browser autoplay
policy may require clicking **Enable partner audio** on the remote participant tile. One
active call tab per participant is allowed; a stale session expires after 45 seconds.
Navigating away, ending the room, room expiry, and unrecoverable call/signaling failure
release local devices.
If a partner leaves, existing capture tracks are stopped and must be explicitly enabled again.

By default, ICE uses `stun:stun.l.google.com:19302` to discover network addresses. STUN is
not a media relay. On restrictive networks a direct connection may fail even when both
users can reach MaHoura over HTTPS/Tailscale. For reliable cross-network calls, configure a
reachable TURN service and its Coturn REST API shared secret in the relevant `.env.dev` or
`.env.prod`:

```dotenv
PARTY_CALL_STUN_URL=stun:stun.l.google.com:19302
PARTY_CALL_TURN_URL=turns:your-turn-host.example:5349
PARTY_CALL_TURN_SECRET=replace-with-a-long-random-shared-secret
PARTY_CALL_TURN_TTL_SECONDS=3600
PARTY_CALL_ICE_TRANSPORT_POLICY=all
```

The TURN hostname above is a placeholder, not a provided server. Configure Coturn with
`use-auth-secret` and the same `static-auth-secret`; MaHoura creates a room- and call-session-scoped username
and HMAC-SHA1 credential whose expiry is bounded by `PARTY_CALL_TURN_TTL_SECONDS` (60–86400,
default 3600). Credentials are visible to authenticated room members in their own browser,
as WebRTC requires, but are not reusable indefinitely. Existing static
`PARTY_CALL_TURN_USERNAME` / `PARTY_CALL_TURN_PASSWORD` values remain supported for
compatibility; migrate to the shared-secret mode. Set `PARTY_CALL_STUN_URL=` to disable
public STUN. Set `PARTY_CALL_ICE_TRANSPORT_POLICY=relay` temporarily to verify that TURN
works end-to-end; restore `all` afterwards. Recreate the API container after changing
these values. TURN relays encrypted media if a direct ICE route is unavailable; no TURN
server is bundled. Keep MaHoura on a private network.

See [`docker/coturn/turnserver.conf.example`](../docker/coturn/turnserver.conf.example)
for a minimal Coturn configuration example. The TURN host must expose its listening ports
and configured relay port range through its firewall and NAT; a hostname alone does not
make a TURN server reachable.

`pnpm party:smoke dev --mkv` checks authenticated call signaling alongside the existing
film and chat scenarios. For the media path, use the browser acceptance test or two real
browsers: join, enable each device, verify audio/video, toggle off, switch films, and leave.
