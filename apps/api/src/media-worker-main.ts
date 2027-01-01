import { Logger } from '@nestjs/common';
import { resolve } from 'node:path';
import { PartyDatabase } from './party/party.database';
import { PartyEvents } from './party/party.events';
import { PartyMediaAssets } from './party/party.media-assets';
import { PartyMediaWorker } from './party/party.media-worker';

// Separate process: no HTTP server, browser sessions, or LiveKit credentials.
const logger = new Logger('MediaWorker');
const directory = resolve(process.env.PARTY_MEDIA_DIR ?? '.party-media');
const db = new PartyDatabase(directory);
const events = new PartyEvents();
const assets = new PartyMediaAssets(directory, db);
const worker = new PartyMediaWorker(db, assets, (id) => events.notify(id));
let closing = false;
let pollWork: Promise<void> | undefined;
let durationWork: Promise<void> | undefined;

function poll() {
  if (closing || pollWork) return;
  pollWork = worker
    .poll()
    .catch(() => logger.warn('Media job scan will be retried'))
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

const pollTimer = setInterval(poll, 1000);
const durationTimer = setInterval(probe, 5000);
poll();
probe();

async function shutdown() {
  if (closing) return;
  closing = true;
  clearInterval(pollTimer);
  clearInterval(durationTimer);
  await Promise.all([pollWork, durationWork]);
  await worker.destroy();
  await events.destroy();
  await assets.destroy();
  await db.destroy();
}
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    void shutdown().catch(() => {
      logger.error('Media worker shutdown failed');
      process.exitCode = 1;
    });
  });
}
