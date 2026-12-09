# Phase 2 — Multi-participant rooms

## Scope

Phase 2 moves room membership from the fixed `host`/`guest` pair to durable participants with explicit roles. A room supports 2–8 active participants. Shared playback, playlist, upload permissions, chat, reactions, typing presence, invitations and participant moderation are multi-participant aware.

This phase does **not** implement group audio/video. The existing WebRTC implementation remains a two-peer P2P call. The API rejects call signaling when more than two participants are active, and the UI explains that group media requires the SFU/media-server phase (for example, LiveKit). Do not advertise this phase as Google Meet-style group calling.

## Data model

- `party_rooms.max_participants`: room capacity, constrained to 2–8. New rooms default to 8; existing rooms are migrated to capacity 8 as well.
- `party_participants`: one row per room membership, with a SHA-256 session-token hash, display name, role, status and timestamps. Raw session tokens remain in the existing HttpOnly room cookie and are never persisted.
- `party_invites`: hashed, revocable invitations with role, usage limit and expiry. The raw invitation is returned once at creation. The original host-derived invitation is migrated for existing rooms as a one-time invitation; new rooms receive a reusable invitation sized to the room capacity. Each participant records the invitation used to join; kicking a participant revokes that invitation as well as invitations they created, so the owner may need to issue a fresh link for remaining guests who had not used the shared link yet.
- `party_events`: chat and reactions now retain `participant_id` and `participant_name`; the legacy `role` column remains for backward-compatible clients and old rows.

The schema is migrated idempotently at application startup under the existing PostgreSQL advisory lock. Existing `host_hash`, `guest_hash`, `guest_session_hash`, `host_name` and `guest_name` columns remain during the compatibility period.

## Roles and permissions

| Capability                        | Owner | Moderator | Participant |
| --------------------------------- | ----: | --------: | ----------: |
| Watch and control shared playback |   Yes |       Yes |         Yes |
| Chat, reactions and typing        |   Yes |       Yes |         Yes |
| Upload and manage playlist        |   Yes |       Yes |          No |
| Create participant invitations    |   Yes |       Yes |          No |
| Create moderator invitations      |   Yes |        No |          No |
| Remove participants               |   Yes |      Yes* |          No |
| Change roles / transfer ownership |   Yes |        No |          No |
| End room                          |   Yes |        No |          No |

`*` A moderator cannot remove the owner or another moderator. Participants can leave themselves. The owner must transfer ownership before leaving.

## HTTP API additions

All routes are under `/api/party/rooms/:id` and use the existing room-scoped HttpOnly cookie.

- `POST /api/party/rooms` accepts `{ name, maxParticipants? }` (2–8; default 8).
- `POST /:id/invites` accepts `{ role?: 'participant' | 'moderator', maxUses?: 1..7, expiresInMinutes?: 5..10080 }`. The owner may issue moderator invitations; moderators may issue participant invitations. The response includes the raw `invite` exactly once.
- `DELETE /:id/invites/:inviteId` revokes an invitation.
- `DELETE /:id/participants/:participantId` removes a participant subject to role rules.
- `PATCH /:id/participants/:participantId/role` accepts `{ role: 'owner' | 'moderator' | 'participant' }`. Only the owner can change roles. Transferring ownership demotes the previous owner to moderator in the same transaction.
- `POST /:id/leave` leaves the room and clears the room cookie.
- `POST /:id/presence` refreshes the participant lease. The browser sends this heartbeat every 60 seconds; inactive non-owner memberships are reclaimed after five minutes when an invitation is issued or redeemed.

The room snapshot now includes `participantId`, `participantRole`, `permissions`, `participants`, `maxParticipants`, invitation metadata for managers, and participant-attributed chat events. The legacy `role: 'host' | 'guest'` and `hostName` / `guestName` fields remain temporarily for compatibility with the current 1:1 call client.

## Realtime fan-out

PostgreSQL remains the source of truth. Each API instance keeps local SSE listeners. After a committed room mutation, the instance emits locally and publishes a small room notification to Redis channel `mahoura:party:events:v1`. Other API instances consume the notification and refresh their SSE snapshots from PostgreSQL. Notification payloads contain only a room identifier and source instance identifier; no session tokens or media data are published.

Typing presence is ephemeral and participant-keyed. It is mirrored through the same Redis channel and expires after four seconds. It is not stored in PostgreSQL.

## Operational notes

- Redis must be configured for cross-instance SSE fan-out. The existing Compose services already provide authenticated Redis to the API.
- PostgreSQL remains required for durable membership, invitations, room state and event history.
- The current `PartyCall` P2P signaling state is still process-local and intentionally remains 1:1. Do not horizontally scale the call-signaling path without sticky routing or a later shared signaling/SFU implementation.
- Media files still use the existing shared media volume. Multiple API instances must mount the same durable media storage before being deployed together.
- No destructive database or Docker volume reset is required for this migration.

## Validation

Run the standard quality gates and the extended smoke test:

```powershell
pnpm verify
pnpm docker:dev:smoke
pnpm party:smoke dev
pnpm party:smoke dev --mkv
```

The smoke test covers capacity validation, reusable and revoked invitations, moderator invitations, role changes, moderator removal, participant leave, participant-attributed chat, legacy two-peer signaling, upload/resume, playback concurrency, SSE, and MKV conversion.

## Phase 3 status

The two-peer P2P call described in this Phase 2 snapshot was superseded by
[Phase 3 — SFU group media](phase-3-group-media.md). Current builds use LiveKit for
multi-participant audio, video and screen sharing; the old `PartyCall` SDP/ICE polling
endpoint is no longer part of the active API.
