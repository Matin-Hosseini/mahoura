# Phase 8 — Advanced cinema controls

## Player behavior

- Keep up to four local SRT/WebVTT files per active film, each limited to
  2 MiB and 10,000 cues. Switch tracks without reloading the movie. Each
  subtitle remembers its own delay. Fine delay accepts tenths of a second,
  bounded to ±30 seconds. Subtitle text remains plain text.
- Set subtitle background (translucent, solid black or shadow-only) and
  size. Fit the image inside the screen or fill it by cropping the edges.
- Where the browser exposes the movie's embedded audio tracks, select one
  locally. The setting does not affect the Live Lounge or other viewers.
  Track availability depends on the container, codecs and browser.
- Use native Picture-in-Picture where the standard API is supported.
  Native video windows do not necessarily display HTML subtitle overlays
  or room controls. Shared room state remains authoritative; native OS
  playback controls are not shared commands.
- Switch between elapsed and remaining time. J/L and left/right skip;
  up/down changes local volume; 0–9 seeks to 0–90 percent of the film.
  Shared seek and playback commands still use the existing room protocol.
- Save an explicit personal bookmark in the current browser tab. It is
  keyed by the room video URL and version, and is never applied
  automatically. Seek room to saved position explicitly sends a normal
  synchronized playback command. The authoritative room playback position
  remains server-side.

Changing films remounts the player; subtitle tracks and display settings
reset. Personal bookmarks survive reloads in the same tab, not a closed
browser session. No media file, subtitle text, or bookmark is uploaded by
the new local controls.

## Scope limits

This phase improves the existing authenticated byte-range video player. It
does not add adaptive bitrate HLS, server-side alternate audio extraction,
or a video transcoding queue. Those require a separate media pipeline,
storage and authorization design. Existing MKV conversion is unchanged.
Native audio track and Picture-in-Picture support is browser-dependent.

No dependency, API, database or Docker configuration changes are required.

## Incremental Docker development

For existing healthy development containers, run this in a dedicated
terminal and keep it open while editing source or applying patches:

```powershell
pnpm docker:dev:watch
```

The existing Compose watch rules have initial synchronization enabled for
the application source directories. Web edits use Next.js HMR; API source
edits use sync+restart. Package manifest, lockfile, and Dockerfile edits
trigger builds. This patch only changes watched web sources and
documentation, so a no-cache image refresh is unnecessary.

After Watch reports completion, run checks in a second terminal:

```powershell
pnpm --filter web exec vitest run components/party/cinema-player.test.tsx components/party/cinema-media.test.ts components/party/subtitles.test.ts
pnpm verify
pnpm docker:dev:smoke
pnpm party:smoke dev
pnpm party:smoke dev --mkv --sync-timeout
```

## Manual verification

1. Join a room in two browsers and play an existing film. Change display
   fit, volume, subtitle background and subtitle track in one browser only.
   Verify that the other browser's presentation and playback remain unchanged.
2. Load two local subtitle files, give them different delays, switch between
   them and verify that each retains its delay. Change to a new film and
   confirm the old subtitles are not carried over.
3. If an embedded multi-audio film is supported by the browser, switch its
   audio track and confirm that the movie stays synchronized and the lounge
   is unaffected. Test the unsupported-browser notice too.
4. Enter and leave Picture-in-Picture; verify that the room timeline remains
   authoritative and that browser-specific subtitle limitations are clear.
5. Save a bookmark, move to another point in the film, and reopen settings.
   Confirm the stored position stays personal until the explicit shared
   seek button is used. Change films and verify bookmark separation.
6. Verify keyboard shortcuts, existing play/pause, buffering recovery,
   participant audio, device management and room moderation.
