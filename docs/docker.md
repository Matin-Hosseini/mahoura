# Docker operations

## Layout and isolation

Both stacks are independent Compose projects (`mahoura-dev`, `mahoura-prod`), with their own app/data bridges, PostgreSQL and Redis instances, credentials, and named persistent volumes. Never combine the two Compose files with multiple `-f` flags. Do not override the project names with the same `-p` or `COMPOSE_PROJECT_NAME`. BuildKit may reuse dependency layers and build cache; this is not runtime data sharing.

| Service           | Development host port | Production host port |     Container port |
| ----------------- | --------------------: | -------------------: | -----------------: |
| Next.js           |                  3000 |                 8080 |               3000 |
| NestJS            |                  3001 |                 8081 |               3001 |
| PostgreSQL        |                  5433 |                 5434 |               5432 |
| Redis             |                  6380 |                 6381 |               6379 |
| LiveKit signaling |              7880/TCP |         External SFU |           7880/TCP |
| LiveKit media     |    7881/TCP, 7882/UDP |         External SFU | 7881/TCP, 7882/UDP |

All published ports bind to 127.0.0.1 by design. The web service connects to the API through the `app` bridge, and only the API is attached to both `app` and `data`. Development also runs a single-node LiveKit SFU on the `app` bridge; its signaling and ICE ports are published to localhost for browser media connections. Production does not bundle an SFU container and must be configured with LiveKit Cloud or a separately deployed LiveKit host. The data bridge is project-scoped, not an `internal: true` network, so loopback DB ports remain available for local tooling. Network names, volume names, and image tags are different between environments. For public testing, Tailscale Funnel listens on its HTTPS port 443 and forwards to the loopback Web port 8080; this is a host-level ingress, not an additional Compose port mapping.

PostgreSQL 18 persists at `/var/lib/postgresql` (not the pre-18 `/var/lib/postgresql/data` mount). Redis uses AOF with every-second fsync and `/data`. Application containers are disposable and non-root; production has no source bind mounts or development dependencies. Images use versioned major tags; their patch versions may change when rebuilding. Record image digests and scan images before actual release.

## First run

Prerequisites: Docker Desktop running Linux containers, Compose v2.32 or newer, Node 24 for the local scripts, and network access to Docker Hub and npm. The development stack pulls the pinned `livekit/livekit-server:v1.13.11` image. Check `docker compose version`. When a feature patch changes workspace dependencies, regenerate `pnpm-lock.yaml` on the host with the pinned pnpm version using `pnpm install --lockfile-only --no-frozen-lockfile`, then run `pnpm install --frozen-lockfile` and commit the lockfile with the manifests. Phase 3 adds `livekit-server-sdk` to the API and `livekit-client` to the Web app.

```powershell
pnpm docker:env
docker compose --env-file .env.dev -f compose.dev.yaml config --quiet
docker compose --env-file .env.prod -f compose.prod.yaml config --quiet
```

The script creates `.env.dev` and `.env.prod` with independent cryptographically random admin, application and Redis passwords. LiveKit development credentials are deliberately defined in `docker/livekit/dev.yaml`; they are local-only test credentials and are not generated or reused in production. It never overwrites an existing file. The files are gitignored and excluded from the build context and source snapshot. Protect them with host file permissions, especially on Windows. Do not print full interpolated Compose configuration or commit these files.

Compose injects credentials as environment variables: Docker administrators can inspect them. This is suitable for the local isolated stacks, not a replacement for a production secret manager. External deployment must inject credentials securely, remove unnecessary database/API port publications, and terminate TLS at an appropriately configured reverse proxy. The development and production databases must not share credentials or volumes.

## Development

For daily development, use the repository scripts. Start the stack in detached mode, then run Compose Watch in a second terminal:

```powershell
pnpm docker:dev:up
pnpm docker:dev:watch
```

`docker:dev:up` builds and waits for healthy services. Compose Watch syncs explicitly selected source paths into the two separate application containers. The LiveKit container is an independent media server and does not watch application source. Next.js HMR handles Web changes. For API source changes, Compose Watch uses `sync+restart` and the API runs a one-shot Nest start; this keeps a single API process and avoids overlapping Nest CLI and Compose restart watchers. Windows `node_modules`, `.next`, `.turbo` and `dist` are neither mounted nor selected for sync. Dependency manifests and lockfile edits trigger a rebuild. Changes outside watched paths require a rebuild to reach the containers. Update the Dockerfile manifest COPY list and watch rebuild triggers when adding a workspace. Restart Watch after editing Compose rules; apply runtime configuration changes with `pnpm docker:dev:up` and rebuild when image contents change. Recreating a container from an old image discards its previously synced files; start Watch again to sync the configured paths.

To install a dependency, update the workspace manifest and lockfile together using the pinned pnpm version on the host, then let Watch rebuild. Do not modify a container's manifest as a substitute for committing the lockfile.

```powershell
pnpm docker:dev:build
pnpm docker:dev:up
pnpm docker:dev:logs
pnpm docker:dev:smoke
pnpm party:smoke dev
pnpm party:smoke dev --mkv
pnpm docker:dev:down
```

## Production-mode build and run

The production Compose project is named `mahoura-prod` and is independent from `mahoura-dev`. It builds these project-owned images:

- `mahoura-web:prod` — Next.js standalone server
- `mahoura-api:prod` — NestJS production runtime with FFmpeg
- `mahoura-postgres:prod` — PostgreSQL 18 with the app-role initializer

Redis uses the upstream `redis:8-alpine` image. The production containers have no source bind mounts and do not run development servers. Application containers run as non-root, drop Linux capabilities, use init processes, bounded logs and graceful shutdown. The production data volumes are separate from development.

Generate the independent production secrets once (this also creates `.env.dev` if it does not exist):

```powershell
pnpm docker:env
```

Validate and build the production images:

```powershell
docker compose --env-file .env.prod -f compose.prod.yaml config --quiet
pnpm docker:prod:build
```

Start the already-built images without rebuilding them:

```powershell
pnpm docker:prod:up
docker compose --env-file .env.prod -f compose.prod.yaml ps
```

The `docker:prod:up` command uses `--no-build`; it will not silently rebuild the application. To include later source changes in production, run `pnpm docker:prod:build` again, then `pnpm docker:prod:up`. Compose recreates containers whose image changed.

The Web service is published only on `127.0.0.1:8080`. The API (`127.0.0.1:8081`), PostgreSQL (`127.0.0.1:5434`) and Redis (`127.0.0.1:6381`) are also loopback-only for local diagnostics. The public ingress described below exposes **only Web**; Web proxies API requests over the private Compose network. No database or API port is exposed to the public internet. In production, the Web proxy forces the API session cookie's `Secure` attribute even though the internal container-to-container hop uses HTTP.

PostgreSQL 18 persists at `/var/lib/postgresql` (not the pre-18 `/var/lib/postgresql/data` mount). Redis uses AOF with every-second fsync and `/data`. PostgreSQL creates a dedicated non-superuser application role on first initialization. The application role may create tables in `public`; the product schema is initialized by the API at runtime. There is no separate migration runner yet.

## LiveKit SFU configuration

The development stack includes a single LiveKit node. The API uses the private address
`http://livekit:7880`; the browser uses `ws://127.0.0.1:7880`. UDP mux on 7882 is mapped
to localhost for local browser testing, and TCP fallback is mapped on 7881. This is a
development-only network configuration; it is not suitable for remote users. The local
LiveKit API key and secret are fixed, public development credentials shared by the API and
`docker/livekit/dev.yaml`. The secret is at least 32 characters to satisfy LiveKit's server
validation. Never reuse these values outside local development.

Production Compose deliberately does not start a LiveKit container. Configure the API
environment with `LIVEKIT_URL`, `LIVEKIT_PUBLIC_URL`, `LIVEKIT_API_KEY`,
`LIVEKIT_API_SECRET` and optionally `LIVEKIT_TOKEN_TTL_SECONDS`. Use an HTTPS endpoint
for the server API URL where required and a `wss://` browser endpoint. Keep the API secret
in a production secret manager; never put it in `NEXT_PUBLIC_*` variables or the web
container.

For self-hosting, deploy LiveKit separately with a stable public IP/domain, TLS termination,
and the documented ICE TCP/UDP firewall ports. A typical deployment exposes WSS through
443, WebRTC TCP fallback on 7881 and UDP media on 50000–60000 (or a configured UDP mux).
TURN may be needed for restrictive networks. See the [LiveKit self-hosting port guide](https://docs.livekit.io/transport/self-hosting/ports-firewall/).

**Tailscale Funnel publishes only the web/API-over-HTTPS path. It does not forward the
LiveKit UDP media plane.** A Funnel URL alone therefore does not make group calls reachable
from the public internet; use LiveKit Cloud or separately expose the SFU and its ICE ports.

When LiveKit is not configured in production, room playback and chat remain available but
group media is disabled. `/health/ready` intentionally does not fail when the optional media
provider is down; this keeps the Watch Party data plane available during an SFU outage.

## Public HTTPS link without buying a domain

For a public HTTPS test of the MaHoura web application, use **Tailscale Funnel** from the Windows host. It gives the production Web container a public HTTPS address under Tailscale's automatically assigned `*.ts.net` hostname. You do not need to buy or configure your own domain, expose your home router, obtain a static public IP, or configure port forwarding.

The Tailscale client runs on the Windows host, not in the application containers. It forwards public HTTPS traffic to the loopback-only Web port `127.0.0.1:8080`; API, PostgreSQL and Redis remain private. The guest only needs a browser and does not need a Tailscale account or client.

Prerequisites:

1. Install Tailscale on the Windows host and sign in: <https://tailscale.com/download>.
2. In the Tailscale admin console, ensure MagicDNS and HTTPS certificates are enabled and Funnel is permitted for your tailnet. The first Funnel start may open an approval page.
3. Start the production stack using the steps above.

Start the public link:

```powershell
pnpm docker:prod:public
tailscale funnel status
```

The helper checks `http://127.0.0.1:8080/api/health`, starts Funnel in the background on HTTPS port 443, and prints the public URL. Open that **public URL** (not `localhost`) on your own browser, create a room, and use **Copy invite** inside the room. The invitation builder uses the current browser origin, so opening the room from the public URL ensures the copied invite points to the public HTTPS address.

To stop exposing the app:

```powershell
pnpm docker:prod:public:off
```

To stop the production containers while preserving their named data volumes:

```powershell
pnpm docker:prod:down
```

Do not use `down -v` unless you intentionally want to delete the production database, Redis data and uploaded media.

### Public-link behaviour and limits

- The `*.ts.net` hostname is assigned by Tailscale; it is not your raw public IP and it is not a custom domain you own. It is the no-purchase HTTPS option selected for this test.
- The Funnel URL is publicly reachable by anyone who has it. Room contents still require the one-time room invitation, but the landing page itself is public and anyone who discovers the base URL can open it. Share only the room invite with the intended guest.
- The host computer, Docker Desktop, production containers and Tailscale must remain running. Turning off Funnel or shutting down the host makes the link unavailable.
- Funnel has non-configurable bandwidth limits. This is suitable for a private test, not a permanent public media-hosting service.
- Group WebRTC media is relayed through LiveKit, not directly peer-to-peer. The public web URL does not expose the SFU; configure a separately reachable LiveKit endpoint and ICE ports as described in [LiveKit SFU configuration](#livekit-sfu-configuration).
- A raw `http://<public-ip>:8080` link is deliberately not the recommended route: it is not a secure context for browser camera/microphone permissions. Direct-IP HTTPS would additionally require a publicly reachable address, router/firewall configuration and automated certificate issuance/renewal.

Cloudflare Quick Tunnels are not used here because Cloudflare documents that they do not support Server-Sent Events, while this app uses SSE for room updates. Tailscale Funnel is used as the HTTPS reverse proxy instead.

## Health and smoke tests

`/health/live` reports API process liveness. `/health/ready` checks PostgreSQL, Redis, media storage and the external media worker; it returns 200 only if all required dependencies are reachable, otherwise 503 with dependency statuses. Next.js `/api/health` calls the API over Docker networking and returns 200 or 503 without revealing internal addresses. The ordinary unit and API E2E suite overrides the dependency checker; the smoke script exercises real services.

```powershell
node scripts/docker-smoke.mjs dev
pnpm docker:prod:smoke
# With both environments running:
node scripts/docker-smoke.mjs both
```

The `both` mode also writes a temporary table and expiring Redis key to development, verifies both are absent from production, and cleans them up. CI runs both stacks alongside each other, verifies the published database ports, then exercises development MinIO and Redis outages and recreates the development data containers to verify persistence while production remains available. Use the optional `--exercise-dev-recovery` flag only in a disposable development stack. To test HMR manually, edit an existing visible web heading and an API response, verify both change without rebuilding, and revert the edits. To test dependency outages safely, stop Redis in **development**, verify API readiness becomes 503 while liveness stays 200, restart Redis, and wait for readiness to recover.

## Shutdown, persistence and backup

```powershell
docker compose --env-file .env.dev -f compose.dev.yaml down
docker compose --env-file .env.prod -f compose.prod.yaml down
```

`down` keeps named data volumes. The expected names are `mahoura-dev_postgres_data`, `mahoura-dev_redis_data`, `mahoura-prod_postgres_data` and `mahoura-prod_redis_data`. Verify using `docker volume ls`. Run `down -v` only when intentionally destroying that environment's databases (CI uses it for ephemeral data). Old volumes from earlier Docker experiments are not used by these projects; inspect them before removing them. Do not use `docker system prune --volumes`.

PostgreSQL initialization scripts only run on an empty volume. Changing `.env` does not rotate the initialized PostgreSQL roles. Rotate passwords explicitly using a maintenance procedure and update the environment files consistently. Back up PostgreSQL using `pg_dump` and test restore; configure Redis persistence/backup according to future data retention needs. Persistent volumes alone are not backups. No automated backup or public deployment is configured in this scaffold.
