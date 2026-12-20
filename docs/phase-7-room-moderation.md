# Phase 7 — Room moderation

## Behavior

- Owners and moderators can lock/unlock admission. Valid invitations cannot
  be redeemed while locked. The lock does not consume invitations, end existing
  sessions or affect synchronized playback.
- Owners can manage non-owner participants. Moderators can manage ordinary
  participants only. Self-moderation and targeting the owner are rejected.
- The room manager can independently prohibit microphone, camera and screen
  sharing publication. Screen share restrictions include screen audio.
- The authoritative policy is persisted in PostgreSQL. The API updates an
  active LiveKit participant and restricts subsequent tokens. Remaining
  disallowed tracks are muted on the SFU. An offline participant receives
  the new policy on their next token request.
- Allowing a source does not start capture or remotely unmute it.
- Owners retain their existing ability to transfer ownership; a restricted
  new owner receives default media permissions. Existing playback and
  invitation roles are unchanged.
- SSE snapshots distribute the lock and per-member media policies. Only
  managers receive the most recent 20 moderation entries; the room retains
  at most 100. Room expiry/deletion cleans them up.
- Phase 5 device selection and Phase 6 local listening preferences remain
  separate from server-side publication policy.

The idempotent schema setup adds the room lock, publishing flags and bounded
moderation log. Existing rooms remain unlocked with all publishing flags
enabled. No new dependency or environment variable is required.

## Limits

This is admission locking, not a waiting-room request/approval queue. A locked
guest can retry with the same valid invitation after the room is unlocked.
Waiting-room approval is a separate follow-up.

PostgreSQL and LiveKit do not share a transaction. If a network failure happens
after the SFU receives a permission change but before the database commits,
retry the desired setting from the manager panel to reconcile the state.
Permission updates can fail when LiveKit is unavailable. The API does not
report a successful changed database policy in this case.

Previously issued tokens may still be accepted by self-hosted LiveKit until
their expiry (including server-refreshed tokens). The application serializes
fresh token issuance and policy changes, but does not claim instant revocation
of every cached token. Treat this as cooperative room moderation, not a
security isolation boundary against a client replaying stale credentials.
Test real browser capture, SFU permissions and reconnect behavior before
public deployment.

## Checks

```powershell
pnpm --filter api test
pnpm --filter web exec vitest run components/party/room-moderation.test.tsx lib/party-proxy-path.test.ts components/party/call-panel.test.tsx
pnpm verify
pnpm docker:dev:refresh
pnpm docker:dev:smoke
pnpm party:smoke dev
pnpm party:smoke dev --mkv --sync-timeout
```

With owner, moderator, and ordinary participant in separate browsers:

1. Lock the room and try a valid invitation. Verify rejection without consuming
   the invitation. Unlock and retry successfully.
2. Start a guest microphone and camera. Block microphone. Verify the other
   browsers no longer receive that microphone, camera remains available, and
   the guest cannot enable the microphone again through the normal controls.
3. Allow microphone and verify that the guest must choose to enable it.
4. Repeat for camera and screen share, including screen audio.
5. Check that media restrictions survive leaving/rejoining the lounge and fresh
   token issuance with the same room membership.
6. Verify moderator cannot restrict owner or another moderator; ordinary
   participants cannot modify any moderation setting.
7. Verify the recent moderation log is visible to managers only. Transfer the
   owner role and confirm the new owner has full publishing rights.
8. Verify shared playback, chat, individual audio volume, local mute and device
   selection still behave as in earlier phases.
