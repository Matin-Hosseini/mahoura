# Phase 9 — Stabilization and security (phase 1 of the audit)

- API-wide fixed-window limits and concurrent SSE connection caps protect the
  single API process. The proxy does not expose a trusted end-user IP to Nest;
  limits use bounded global, room and session buckets instead of trusting
  caller-supplied forwarding headers. For multi-instance or public hosting,
  enforce distributed limits at a trusted ingress as well.
- Set a 64-digit random hexadecimal `PARTY_CREATE_KEY` in the production environment file before
  exposing the site publicly. The key is optional for local/private use and
  protects room creation only; invitations and existing rooms are unchanged.
  The web client requests it after a rejected creation request. Never commit it.
- The final S3 upload chunk records a pending publication in PostgreSQL before
  transferring the object outside the room transaction. A five-second recovery
  sweep retries interrupted pending uploads. The last acknowledged offset stays
  at the previous chunk until publication succeeds; a retry must select the same
  file. The client may receive a transient error while recovery is running.
- On successful publication the committed offset becomes the declared size.
  Existing local-file mode continues to acknowledge the final chunk immediately.
- Asset-specific PostgreSQL advisory locks serialize publication, legacy migration
  and deletion. Deletion intents for local and object media share the existing
  durable deletion table. Cleanup locks rooms before participants and sends room
  notifications only after commit.
- Managers can cancel an incomplete active upload. Cancellation increments film
  and playback versions and enqueues the old assets for deletion. A stale upload
  or cancellation cannot change the new film. The same file can be selected
  again after cancellation.
- No new dependencies are required. The idempotent schema adds two boolean
  columns to persist final publication state.

## Verification

Run the repository verification and Docker smoke commands. Manually check:

1. Create a private room; set a production creation key and verify an incorrect
   key is rejected without consuming room capacity. Verify a valid key works.
2. Upload a real compatible MP4; interrupt MinIO during the final chunk. Control
   playback/chat in another room and check that the database stays responsive.
   Restore MinIO; wait for recovery or resume the same file.
3. Interrupt an active upload, cancel it as owner, and select another film.
   Verify the new version is accepted and old chunks/cancellations return 409.
   Try cancelling as an ordinary guest; expect 403.
4. Cancel during publication and restart the API; verify the old object and
   staging files are eventually removed, without deleting the new film.
5. Exercise simultaneous join, moderation, heartbeat and expiry cleanup against
   a test database. Confirm no deadlock and no stale membership.
6. Run MKV, HLS and object-storage smoke tests, including deletion and restart.

## Known limitations

Single-instance per-process rate limits are not distributed. Public ingress
still requires trusted network limits, HTTPS and a creation key. LiveKit
operations retain their existing transaction and token-revocation semantics.
FFmpeg workers remain part of the API process. This change does not add
cross-instance staging, a general durable worker queue or full-file checksums.
