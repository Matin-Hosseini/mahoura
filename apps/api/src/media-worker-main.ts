import { Logger } from '@nestjs/common';
import { resolve } from 'node:path';
import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { DependenciesService } from './health/dependencies.service';
import { WorkerStatus } from './health/worker-status';
import { PartyDatabase } from './party/party.database';
import { PartyEvents } from './party/party.events';
import { PartyMediaAssets } from './party/party.media-assets';
import { PartyMediaWorker } from './party/party.media-worker';

// Separate process: only an internal health server, no user sessions or LiveKit credentials.
const logger = new Logger('MediaWorker');
const directory = resolve(process.env.PARTY_MEDIA_DIR ?? '.party-media');
const db = new PartyDatabase(directory);
const events = new PartyEvents();
const assets = new PartyMediaAssets(directory, db);
const worker = new PartyMediaWorker(db, assets, (id) => events.notify(id));
const status = new WorkerStatus();
const dependencies = new DependenciesService();
let closing = false;
let pollWork: Promise<void> | undefined;
let durationWork: Promise<void> | undefined;
let stagingWork: Promise<void> | undefined;
let toolsWork: Promise<void> | undefined;
let encoderTools = false;

function poll() {
  if (closing || pollWork) return;
  pollWork = worker
    .poll()
    .then(() => status.succeeded())
    .catch(() => {
      status.failure();
      logger.warn('Media job scan will be retried');
    })
    .finally(() => {
      pollWork = undefined;
    });
}

function probe() {
  if (closing || durationWork) return;
  durationWork = worker
    .recoverDuration()
    .catch(() => logger.warn('Media duration probe will be retried'))
    .finally(() => {
      durationWork = undefined;
    });
}

function checkTools() {
  if (closing || toolsWork) return;
  const run = promisify(execFile);
  toolsWork = Promise.all(
    ['ffmpeg', 'ffprobe'].map((binary) =>
      run(binary, ['-version'], { timeout: 3000, maxBuffer: 64 * 1024 }),
    ),
  )
    .then(() => {
      encoderTools = true;
    })
    .catch(() => {
      encoderTools = false;
      logger.warn('Encoder tools are unavailable');
    })
    .finally(() => {
      toolsWork = undefined;
    });
}

const health = createServer((request, response) => {
  response.setHeader('Cache-Control', 'no-store');
  if (request.method !== 'GET') {
    response.writeHead(405).end();
    return;
  }
  if (request.url === '/health/live') {
    response.writeHead(200, { 'Content-Type': 'application/json' }).end('{"status":"ok"}');
    return;
  }
  if (request.url === '/health/metrics') {
    response
      .writeHead(200, { 'Content-Type': 'text/plain; version=0.0.4' })
      .end(status.metrics() + worker.metrics());
    return;
  }
  if (request.url !== '/health/ready') {
    response.writeHead(404).end();
    return;
  }
  void dependencies
    .check()
    .then((result) => {
      if (response.destroyed || response.writableEnded) return;
      const ready = status.ready() && encoderTools && result.status === 'ok';
      response.writeHead(ready ? 200 : 503, { 'Content-Type': 'application/json' }).end(
        JSON.stringify({
          status: ready ? 'ok' : 'unavailable',
          checks: {
            ...result.checks,
            scheduler: status.ready() ? 'up' : 'down',
            encoder: encoderTools ? 'up' : 'down',
          },
        }),
      );
    })
    .catch(() => {
      if (response.destroyed || response.writableEnded || response.headersSent) return;
      response
        .writeHead(503, { 'Content-Type': 'application/json' })
        .end('{"status":"unavailable"}');
    });
});
health.requestTimeout = 10_000;
health.headersTimeout = 5000;
health.listen(3002, '0.0.0.0');

function sweepStaging() {
  if (closing || stagingWork) return;
  stagingWork = worker
    .sweepStaging()
    .catch(() => logger.warn('Encoder staging cleanup will be retried'))
    .finally(() => {
      stagingWork = undefined;
    });
}

const toolsTimer = setInterval(checkTools, 60_000);
const stagingTimer = setInterval(sweepStaging, 60 * 60_000);
const pollTimer = setInterval(poll, 1000);
const durationTimer = setInterval(probe, 5000);
checkTools();
sweepStaging();
poll();
probe();

async function shutdown() {
  if (closing) return;
  closing = true;
  status.stop();
  const healthClosed = new Promise<void>((resolve) => health.close(() => resolve()));
  clearInterval(pollTimer);
  clearInterval(durationTimer);
  clearInterval(stagingTimer);
  clearInterval(toolsTimer);
  await Promise.all([pollWork, durationWork, stagingWork, toolsWork]);
  await worker.destroy();
  await events.destroy();
  await assets.destroy();
  await db.destroy();
  await healthClosed;
  await dependencies.onModuleDestroy();
}
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    void shutdown().catch(() => {
      logger.error('Media worker shutdown failed');
      process.exitCode = 1;
    });
  });
}
