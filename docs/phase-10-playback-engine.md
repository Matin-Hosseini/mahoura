# Phase 10 — Authoritative playback engine (audit phase 2)

## Room time

The authenticated `GET /api/party/rooms/:id/clock` endpoint returns the
PostgreSQL clock in milliseconds. Each connected client takes three initial
samples and one every 15 seconds. The midpoint of the monotonic round trip
and the two database timestamps estimates the offset, subtracting measured
server processing time from the RTT. The lowest recent RTT wins. Probes over two seconds and
samples older than one minute are ignored. Reconnect clears the estimator.
The last accepted SSE snapshot remains the fallback. Different forward and
return path delays still limit precision; exact frame synchronization is not
guaranteed.

The web client requests a 350 ms future anchor for play/playing-seek commands
(`scheduled: true`). The anchor is authoritative with or without buffering
participants; older clients that omit the optional flag retain immediate
starts. Pause is immediate. The sync loop runs every 200 ms, with a scheduled
deadline timer, proportional rate correction limited to ±8%, a 180 ms entry
and 80 ms exit threshold, and the existing 1.25 s hard seek threshold.

## Completion and Auto Next

Duration is probed from a staged MP4/WebM at S3 publication and from a converted
MKV output with bounded FFprobe. Durations are persisted per active film and
queued asset. A separate recovery sweep (one asset every five seconds) probes
local-mode/legacy ready active films and fences updates by film version. S3
legacy recovery may download a seekable temporary copy. An unprobeable
container remains supported with a manager-reported completion fallback.
No FFprobe process or remote file transfer holds the room row lock.

Every 500 ms the server selects due, playing rooms, takes their row locks and
rechecks their timeline. It marks the film completed or atomically promotes the
ready queue head, bumping both revisions where appropriate. A future start or
buffering deadline prevents premature completion. A client cannot mark a
known-duration film completed before the server timeline reaches its end.

`PATCH /api/party/rooms/:id/playback/auto-next` accepts
`{ "enabled": true | false }` from a room manager. The default is enabled,
the setting is persisted in PostgreSQL and included in SSE snapshots. As before,
automatic promotion loads the next fully uploaded head paused at zero. It does
not skip an unfinished head or auto-start a new film; users can select it
manually. This preserves current playlist/codec/autoplay behavior.

## Verification

Run the repository quality checks, Docker development refresh/up and party
smoke with `--mkv --hls --sync-timeout`. The real MKV smoke now starts playback
and observes server-side completion without emitting a browser ended event.
The synthetic transport smoke checks clock authorization, manager-only Auto
Next, persistence, and fallback promotion. Use two browser profiles with
different network delays to check actual drift, scheduled start, reconnect,
buffering, and automatic loading after the manager closes their browser.
Repeat with a paused film and a pending queue head. No new dependencies are
required. Apply API and web changes together; the idempotent schema adds
four room/queue metadata columns plus the Auto Next setting (five total).

## Limits

RTT compensation is an estimate; background tabs and codec/decoder differences
can still introduce delay. The database clock is authoritative. Job scheduling
remains inside the API instance; fully distributed media processing is a later
phase. An unprobeable film cannot have browser-independent natural completion.
