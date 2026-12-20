# Phase 4 — Group playback during buffering and reconnects

## What viewers see

- A short stall stays local. During group playback a browser that is still waiting for video after 850 ms reports a stall. Everyone briefly waits at the server's playhead. The player identifies who is buffering and keeps manual pause and seek available.
- Playback resumes when the last waiting member recovers or leaves, or when the shared 10-second deadline passes. A second viewer joining the wait cannot extend it. A disconnected viewer cannot keep the room paused indefinitely.
- The room accepts a new hold at most once every 25 seconds on the same playback revision. A manual playback command, completion or a film change cancels the hold and starts a new revision. A delayed recovery cannot undo a manual pause.
- On loss of the room event stream, only the affected browser pauses and disables shared controls. A new accepted snapshot restores its playhead. The LiveKit lounge stays mounted. A failed video request can also be retried locally.
- Autoplay permission remains local. A blocked browser can use **Enable playback / sound**.

## Protocol and storage

`POST /api/party/rooms/:id/playback/buffering` uses the existing room cookie. Send a boolean `waiting`, the current film `version` and `expectedPlaybackRevision`. The API derives identity from active membership. Invalid payloads return 400, invalid sessions 401 and stale films or playback revisions 409. Valid duplicate reports are harmless. The response is `{ "ok": true }`. Authoritative state arrives over SSE.

PostgreSQL serializes reports with playback commands under the room row lock. A hold advances the room revision while preserving the playback revision. The first stall fixes `playback.position` at server time and sets `playback.changedAt` to the deadline. The `playing` flag preserves the group's intent. While `playback.buffering` lists participant IDs and the anchor is in the future, pause locally. At expiry the normal elapsed-time formula resumes from that anchor, even after an API restart. Snapshots filter expired IDs. Early release moves the anchor to the current database time.

The existing idempotent migration adds `party_rooms.buffering_ids` and `buffer_again_at`. Deploy API and web together and refresh existing tabs. No new environment variables, dependencies or volume reset are needed.

## Recovery and limits

The client expects full snapshots every two seconds. It replaces a silent stream after eight seconds and retries on a 1, 2, 4, then 8 second schedule. It verifies terminal session errors with an authenticated room read. Old streams and stale revisions cannot reactivate controls.

A monotonic clock projects the server position. During steady playback a drift of 120 ms to 1.25 seconds adjusts local speed by 4% in either direction. Larger drift triggers a seek once data is available. Reconnects and explicit commands align immediately outside a 150 ms tolerance. Network latency, decoding and browser scheduling still affect precision. Offline browsers cannot report a stall.

## Verification

```powershell
pnpm verify
pnpm docker:dev:up
pnpm docker:dev:smoke
pnpm party:smoke dev --mkv --sync-timeout
```

The optional `--sync-timeout` check leaves a report unanswered for the full deadline. Regular party smoke covers authorization, duplicate and concurrent reports, departure, cooldown and manual override.

For browser acceptance use three independent profiles with a long MP4. Throttle one viewer's media requests while keeping SSE online, then restore throughput. Check the wait message and common resume. Repeat with two stalled viewers, remove one and pause manually before the other recovers. Verify the pause persists. Take one browser offline, seek in another and reconnect the first. Verify alignment, local volume and subtitles, and that SSE recovery alone does not recreate the lounge.
