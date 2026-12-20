# Phase 8.1 — Adaptive video streaming

The original film remains the default. An owner or moderator can request adaptive preparation
after upload (and MKV conversion, when applicable). A background FFmpeg job writes two
aligned H.264/AAC video-on-demand renditions, up to 360p and 720p in a 30 fps output,
with nominal video bitrates of 600 and 1800 kbps. Small inputs may be upscaled. The
original file is never overwritten.

- One preparation job per database at a time; the database persists and versions the
  queued/processing/ready/failed state. A subsequent room snapshot resumes interrupted work.
- The worker writes to a staging directory and only publishes complete playlists after both
  renditions succeed. It removes abandoned staging directories when the next job starts.
- Source duration must be known, positive and at most two hours. Each job has a 90-minute
  encoding deadline, a monitored 3 GiB output limit and an 8 GiB adaptive storage budget
  (separate from original upload quotas). FFmpeg may briefly exceed the monitored limit
  between checks; retain adequate free disk space.
- The preparation state is independent of the shared playback revision and timeline.
- Manifest and segment requests require current room membership and the current film version.
  Assets are private, non-cacheable and restricted to generated names.
- Changing films or expiring a room removes its published adaptive assets. An already-running
  encode may finish before its staging directory is discarded; stale results cannot publish.
- Viewers opt into adaptive playback individually. In MSE browsers, hls.js provides Auto and
  manual bitrate selection. Native HLS browsers manage quality themselves. Fatal stream errors
  return the viewer to original playback. Playback synchronization still follows the room
  snapshot and can temporarily buffer the group as in ordinary playback.
- Adaptive renditions contain the first video and optional first audio stream; select Original
  when alternate embedded audio tracks or original frame rate/resolution are required.
  Local subtitle files and personal player controls remain available.
- This is offline VOD preparation, not live transcoding, DRM, CDN delivery or multi-node
  distributed media storage. The existing shared media volume must be available to the API.

## Verification

Install the pinned web dependency and update the workspace lockfile:

```powershell
pnpm --filter web add hls.js@1.6.19 --save-exact
pnpm verify
```

With the updated development containers, run the Docker smoke check and the real-media HLS
smoke scenario:

```powershell
pnpm docker:dev:smoke
pnpm party:smoke dev --mkv --hls --sync-timeout
```

For browser HLS verification, create a private room and upload a short valid H.264/AAC MP4. Join
as a second user. Prepare adaptive video as the owner, wait for the ready state, then
select Use adaptive video, switch from Auto to a fixed bitrate and back to Original.
Verify that both users remain synchronized. In browser network tools check that the
master, variant playlist and segments return 200 with the expected content type. In a
private browser without a room cookie, those same URLs must return 401; after switching
films, authenticated requests to the old version must fail. Verify that a participant
cannot request preparation, that invalid media fails safely and that the original
continues playing. Also check a WebM and a converted MKV, if available.

For ordinary code updates, keep `pnpm docker:dev:watch` running in a separate terminal.
The first installation of hls.js changes the package manifest and lockfile, so rebuild
with the normal Docker cache if Watch was not running when the dependency was installed.
