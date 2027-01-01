import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { compose, eventually, roomRequest, sessionCookie } from './ops-helpers.mjs';

assert.equal(process.argv[2], 'dev', 'This disruptive smoke test is development-only: pass dev.');
const api = 'http://127.0.0.1:3001';
const ready = () => fetch(`${api}/health/ready`, { signal: AbortSignal.timeout(10_000) });
let room;
let cookie;
let stopped = false;
try {
  const initialReady = await ready();
  assert.equal(initialReady.status, 200);
  await initialReady.body?.cancel();
  const created = await roomRequest('', {
    method: 'POST',
    json: { name: 'Worker Recovery' },
    status: 201,
  });
  cookie = sessionCookie(created);
  room = `/${(await created.json()).id}`;

  stopped = true;
  compose('dev', ['stop', 'media-worker']);
  await eventually(async () => {
    const response = await ready();
    assert.equal(response.status, 503);
    assert.equal((await response.json()).checks.worker, 'down');
  });
  assert.equal(
    (await fetch(`${api}/health/live`, { signal: AbortSignal.timeout(5000) })).status,
    200,
  );

  const sample = Buffer.from(
    await readFile(new URL('../apps/web/e2e/fixtures/sample.mkv.b64', import.meta.url), 'utf8'),
    'base64',
  );
  const fingerprint = createHash('sha256')
    .update(sample.subarray(0, 64 * 1024))
    .update(sample.subarray(Math.max(0, sample.length - 64 * 1024)))
    .digest('hex');
  const reserved = await (
    await roomRequest(`${room}/video`, {
      method: 'POST',
      cookie,
      json: { name: 'recovery.mkv', type: 'video/x-matroska', size: sample.length, fingerprint },
    })
  ).json();
  const version = reserved.video.version;
  for (let offset = 0; offset < sample.length; offset += 4 * 1024 * 1024) {
    await (
      await roomRequest(`${room}/video?offset=${offset}&v=${version}`, {
        method: 'PUT',
        cookie,
        body: sample.subarray(offset, offset + 4 * 1024 * 1024),
      })
    ).json();
  }
  const queued = await (await roomRequest(room, { cookie })).json();
  assert.equal(queued.video.processing, true);
  assert.equal(queued.video.ready, false);

  compose('dev', ['start', 'media-worker']);
  stopped = false;
  await eventually(async () => {
    const response = await ready();
    assert.equal(response.status, 200);
    await response.body?.cancel();
  }, 120_000);
  // No browser, SSE subscription, or explicit conversion command is required.
  await eventually(async () => {
    const state = await (await roomRequest(room, { cookie })).json();
    assert.equal(state.video.failed, false);
    assert.equal(state.video.ready, true);
    assert.equal(state.video.version, version);
  }, 120_000);
  console.log('Worker outage detected; persisted MKV conversion recovered after restart.');
} finally {
  if (stopped) compose('dev', ['start', 'media-worker']);
  if (room && cookie) await roomRequest(room, { method: 'DELETE', cookie }).catch(() => undefined);
}
