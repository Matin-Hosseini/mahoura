# Phase 5 — Lounge device settings

## Scope

The Live Lounge has a local audio and video device settings panel. Participants can
select a microphone, camera and, in supported browsers, a speaker or headphone
output for the call. Movie playback, its volume, SSE room synchronization, room
authorization and the LiveKit token route are unchanged.

- The device list includes a system default and available identifiable devices.
- Joining the lounge, listing devices and selecting an inactive input do not open
  the microphone or camera. Enabling an input is a separate explicit action.
- A selected inactive input is applied before its next activation. A currently
  active input can be switched through the LiveKit room.
- Device changes and media reconnections refresh the list. An unavailable
  selection stays visible so the participant can choose a replacement.
- Device enumeration and switching errors are shown locally; a failed selection
  is not committed in the UI.
- Pending media changes are serialized. A stale operation or event from a
  previous call cannot overwrite the current call view.
- Preferences are local to the current call session and reset on leaving and
  rejoining. Device identifiers and labels are not added to application APIs,
  databases or persistent browser storage.

## Browser behavior

Device enumeration and capture depend on browser support, a secure context
(HTTPS or localhost), OS settings and permissions. Before capture permission,
some devices or their names may not be visible. After enabling a microphone or
camera, the list is refreshed. MaHoura never requests extra capture solely to
obtain device names.

Lounge audio routing uses the SFU client output selection. If the browser does
not expose output routing, use the operating system sound settings instead.
Browser permission restrictions can also prevent a listed output from being
selected. The movie uses its existing separate player and is not rerouted by
the lounge setting.

A physically removed device or denied permission may require selecting another
device. Disconnecting or muting a track is managed by the LiveKit client. A
reconnection within the same call retains local selections; a full rejoin
starts with system defaults and capture disabled.

## Verification

Run the focused web tests and the normal repository checks:

```powershell
pnpm --filter web exec vitest run components/party/call-client.test.ts components/party/call-devices.test.ts components/party/call-device-settings.test.tsx components/party/call-panel.test.tsx
pnpm verify
pnpm docker:dev:refresh
pnpm docker:dev:smoke
pnpm party:smoke dev
pnpm party:smoke dev --mkv --sync-timeout
```

The HTTP smoke tests protect the existing API and playback flows. Real capture
permissions, native devices and audio routing also need manual browser checks.

With two browser profiles or two computers:

1. Create a room and join from the other browser. Confirm both participants
   start with microphone and camera off.
2. Open Audio and video devices. Refresh the list and choose a different
   microphone or camera while it is off. Confirm no capture starts until the
   corresponding button is pressed.
3. Enable microphone and camera independently and confirm the other participant
   receives the correct tracks. Switch an active input where multiple devices
   exist. Stop each track and confirm the other is unaffected.
4. Select another audio output in a browser that supports it. Confirm remote
   participant audio is routed there while movie playback is unchanged.
5. Remove a selected USB input while it is off. Refresh or wait for the device
   change notification. Confirm the missing selection is shown and activation
   asks for a replacement. Select the system default or another available input.
6. Deny a capture permission and retry after granting it. Verify the error is
   actionable and the controls become available again.
7. Interrupt the network temporarily and restore it. Confirm the media
   connection recovers independently of the movie synchronization connection.
8. Leave and rejoin the lounge; confirm capture remains off, preferences return
   to defaults, and the device list refreshes.
