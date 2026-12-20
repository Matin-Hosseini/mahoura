# Phase 6 — Participant audio and connection quality

## Scope

The Live Lounge offers an independent volume and local mute control for each
remote participant. Settings affect only the listener's playback of the
remote microphone; they do not mute the publisher, change room permissions,
or alter movie audio. Volume is limited to 0–100 percent.

Mute retains the last selected volume. Unmute restores that level, including
zero if the slider was already at zero. Users can select a level even before
a remote participant publishes a microphone track.

The quality label reports the LiveKit media connection state (Excellent,
Good, Poor, Connection lost, or Unknown). It is not a measurement of movie
buffering, SSE health, latency, or download speed. While media reconnects,
the UI reports reconnecting and temporarily disables per-participant controls.

Preferences stay in memory during the same media room connection, including
temporary reconnections and replacement remote participant objects. Leaving
the lounge or a terminal disconnection resets them. No preferences are
transmitted to the application API or stored persistently. Browser and OS media
playback restrictions still apply; confirm local volume and mute with real
hardware on the target browsers.

## Verification

```powershell
pnpm --filter web exec vitest run components/party/call-participant-audio.test.ts components/party/call-participant-controls.test.tsx components/party/call-client.test.ts components/party/call-panel.test.tsx
pnpm verify
pnpm docker:dev:refresh
pnpm docker:dev:smoke
pnpm party:smoke dev
pnpm party:smoke dev --mkv --sync-timeout
```

With three browser profiles or devices:

1. Join a room and enable two remote microphones. Adjust one voice in the
   listener's Participant audio and connection panel. Confirm the other voice
   and movie output remain unaffected.
2. Mute the first voice locally. Confirm that the other listener still hears
   it, then unmute and verify the previously selected volume returns.
3. Set a volume while the remote microphone is off; enable the remote
   microphone and confirm the selected level is applied.
4. Interrupt and restore the listener's media connection. Confirm quality
   feedback and that the previous audio preferences are restored.
5. Leave and rejoin the lounge; verify defaults and capture-off behavior.
6. Verify microphone, camera and supported speaker selection from Phase 5.
