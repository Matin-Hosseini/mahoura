# Phase 4: production readiness and operational reliability

## Readiness, liveness and metrics

- API `/health/live` reports process liveness only; `/health/ready` now checks PostgreSQL, Redis, the configured object store (authenticated HeadBucket plus local staging write access), and the external media worker. Inline deployments report worker=`disabled`.
- The worker exposes HTTP only on the private Docker data network, port 3002. Its readiness requires a recent successful durable-job scan, PostgreSQL/Redis/media access, and available FFmpeg/FFprobe. There is no host-published worker port.
- The API returns 503 from readiness when a dependency fails, but liveness stays available. This is a health signal, not a blanket HTTP maintenance gate; room operations may still succeed when only the worker is down. Compose starts the worker before the API; after startup it does not automatically restart an unhealthy but running process; inspect logs and recover the failing dependency.
- API `/health/metrics` exposes Prometheus-compatible process-local counters, response duration sums/counts and active requests with bounded route categories. SSE and media streaming durations represent connection lifetime, not request latency. The worker's internal `/health/metrics` reports scheduler scans and active MKV/HLS slots. No room ID, cookie, filename, participant name or address is logged/labelled. Metrics reset on restart. A 5xx log includes only operation, status and elapsed time.
- Scrape these endpoints only on the private or loopback network. There is no external metrics collector, alert delivery, retention or dashboard provisioned in this phase.

## Recovery

The worker periodically removes at most 100 encoder-only staging entries older than 24 hours, under all three global advisory locks. It never removes uploads or published media. A sweep skips if any encoder/duration job is active. Run only the matching version of API and worker; mixed-version deployments do not share the new duration fence.

The new dev-only recovery smoke stops and starts the worker, checks readiness, uploads a valid synthetic MKV while offline, then verifies conversion after restart. The CI recovery scenario also interrupts Redis and MinIO and checks prod isolation. Normal user traffic should not be active during disruptive dev recovery tests.

## Windows development commands

```powershell
pnpm verify
pnpm docker:dev:refresh
pnpm docker:dev:smoke
pnpm party:smoke dev --mkv --hls --sync-timeout
node scripts/object-storage-smoke.mjs dev
pnpm party:worker-recovery dev
pnpm party:load dev 6 20
pnpm --filter web exec playwright install chromium
pnpm test:e2e:web
```

If Docker Hub is unavailable and the existing images and dependencies are already installed, use `pnpm docker:dev:sync` instead of refresh. This recreates only web/API/worker from cached images, copies the source into the stopped containers, and starts them. No image or package is downloaded by the sync script; named data volumes are preserved. Source copied into a writable container layer is temporary. Do a normal build once the registry returns. Stop a running Compose Watch session first.

The load check is bounded to one development room, 2–8 participants and 5–60 snapshot/clock requests per participant per endpoint. It reports p50/p95/max RTT and verifies snapshot revisions, server timestamps, and a concurrent playback command conflict; the p95 default threshold is 2000 ms and can be overridden with PARTY_LOAD_MAX_P95_MS. It is not a full-scale capacity certification. The browser test checks actual playback synchronization. Wait 65 seconds between room-heavy smoke/browser groups if the six-room-creation-per-minute limiter is reached.

Metrics:

```powershell
Invoke-RestMethod http://127.0.0.1:3001/health/ready
(Invoke-WebRequest http://127.0.0.1:3001/health/metrics).Content
docker compose --env-file .env.dev -f compose.dev.yaml exec -T media-worker node -e "fetch('http://127.0.0.1:3002/health/metrics').then(r=>r.text()).then(console.log)"
```

## Backup and restore rehearsal

The database script uses pg_dump custom format and verifies the archive catalog; it refuses to overwrite a backup. A restore rehearsal creates a uniquely named scratch database in development, restores the dump there, verifies the party schema, and drops only that scratch database. It cannot restore into live production or overwrite the application database. Completed dumps may contain private chat and credential hashes; keep them encrypted and access-restricted.

```powershell
$dump = Join-Path $env:USERPROFILE "Downloads\mahoura-dev-$(Get-Date -Format yyyyMMdd-HHmmss).dump"
pnpm db:backup dev $dump
pnpm db:restore:rehearse dev $dump
```

For production, `pnpm db:backup prod $dump` is read-only against the application database. To rehearse a production dump, use a separate secured development environment with no ordinary users. Do not copy production data into a shared CI runner.

A database dump alone is not a complete watch-party backup. For a coordinated full backup, schedule a maintenance window, preserve application configuration and credentials securely, and stop API and media-worker (writers). Dump PostgreSQL; export MinIO's bucket via authenticated mc mirror to a protected external location; copy the stopped API container's /var/lib/mahoura/media staging directory to a protected location, including incomplete uploads. Keep the artifacts together with timestamps and checksums. Ensure spare space before exporting media. Redis presence and event notifications are ephemeral; if preserving Redis state is required, use a supported Redis snapshot procedure separately. Restart writers and verify readiness. Never run down -v for an existing stack.

Reconstruct a full backup only in a fresh isolated stack first: initialize credentials and app-owned schema, restore the dump into an empty database with the application owner, restore the matching bucket objects and staging data, and verify room/session, byte-range, HLS and playback behavior before any cutover. The automated drill covers PostgreSQL only; object-store restoration and cross-service recovery are operational runbook steps, not automatically verified in this patch.

## CI

GitHub Actions now installs Chromium with retry, runs the existing Playwright E2E suite, runs MKV/HLS, worker recovery, storage, bounded load and database restore checks on ephemeral dev infrastructure, then checks development/production isolation and dependency recovery. Failed browser traces are retained briefly. No new package dependencies or cloud observability provider are required.
