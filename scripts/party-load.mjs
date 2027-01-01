import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';
import { roomRequest, sessionCookie } from './ops-helpers.mjs';

assert.equal(process.argv[2], 'dev', 'This bounded load check is development-only: pass dev.');
const participants = Number(process.argv[3] ?? 6);
const iterations = Number(process.argv[4] ?? 20);
assert(Number.isInteger(participants) && participants >= 2 && participants <= 8);
assert(Number.isInteger(iterations) && iterations >= 5 && iterations <= 60);
const threshold = Number(process.env.PARTY_LOAD_MAX_P95_MS ?? 2000);
assert(Number.isFinite(threshold) && threshold > 0);

const latencies = { snapshot: [], clock: [] };
const percentile = (values, fraction) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.ceil(sorted.length * fraction) - 1];
};
let room;
let host;
try {
  const created = await roomRequest('', {
    method: 'POST',
    status: 201,
    json: { name: 'Load Host', maxParticipants: participants },
  });
  host = sessionCookie(created);
  room = `/${(await created.json()).id}`;
  const initial = await (await roomRequest(room, { cookie: host })).json();
  const sessions = [host];
  for (let i = 1; i < participants; i++) {
    const joined = await roomRequest(`${room}/join`, {
      method: 'POST',
      json: { invite: initial.invite, name: `Load Viewer ${i}` },
    });
    sessions.push(sessionCookie(joined));
    await joined.body?.cancel();
  }
  await Promise.all(
    sessions.map(async (cookie) => {
      let lastRevision = -1;
      for (let i = 0; i < iterations; i++) {
        const start = performance.now();
        const state = await (await roomRequest(room, { cookie })).json();
        latencies.snapshot.push(performance.now() - start);
        assert.equal(state.id, room.slice(1));
        assert.equal(state.participants.length, participants);
        assert(state.revision >= lastRevision, 'Snapshot revision went backwards.');
        lastRevision = state.revision;

        const sent = performance.now();
        const clock = await (await roomRequest(`${room}/clock`, { cookie })).json();
        latencies.clock.push(performance.now() - sent);
        assert(Number.isFinite(clock.serverReceived) && Number.isFinite(clock.serverNow));
        assert(clock.serverNow >= clock.serverReceived);
      }
    }),
  );
  // Two participants submit commands against exactly the same playback revision.
  // PostgreSQL fencing must permit exactly one commit.
  const clip = Buffer.from(
    await readFile(new URL('../apps/web/e2e/fixtures/sample.webm.b64', import.meta.url), 'utf8'),
    'base64',
  );
  const fingerprint = createHash('sha256')
    .update(clip.subarray(0, 64 * 1024))
    .update(clip.subarray(Math.max(0, clip.length - 64 * 1024)))
    .digest('hex');
  const reserved = await (
    await roomRequest(`${room}/video`, {
      method: 'POST',
      cookie: host,
      json: { name: 'concurrency.webm', size: clip.length, type: 'video/webm', fingerprint },
    })
  ).json();
  const version = reserved.video.version;
  for (let offset = 0; offset < clip.length; offset += 4 * 1024 * 1024) {
    await (
      await roomRequest(`${room}/video?offset=${offset}&v=${version}`, {
        method: 'PUT',
        cookie: host,
        body: clip.subarray(offset, offset + 4 * 1024 * 1024),
      })
    ).json();
  }
  const before = await (await roomRequest(room, { cookie: host })).json();
  assert.equal(before.video.ready, true);
  const responses = await Promise.all(
    sessions.slice(0, 2).map((cookie, index) =>
      roomRequest(`${room}/playback`, {
        method: 'POST',
        cookie,
        status: [200, 409],
        json: {
          playing: false,
          position: index * 0.25,
          version,
          expectedPlaybackRevision: before.playback.revision,
        },
      }),
    ),
  );
  const statuses = responses.map((response) => response.status).sort((a, b) => a - b);
  assert.deepEqual(statuses, [200, 409]);
  await Promise.all(responses.map((response) => response.body?.cancel()));
  const after = await (await roomRequest(room, { cookie: host })).json();
  assert.equal(after.playback.revision, before.playback.revision + 1);
  console.log('Concurrent playback commands: one commit and one conflict.');

  for (const [operation, values] of Object.entries(latencies)) {
    const p95 = percentile(values, 0.95);
    console.log(
      `${operation}: n=${values.length} p50=${percentile(values, 0.5).toFixed(1)}ms p95=${p95.toFixed(1)}ms max=${Math.max(...values).toFixed(1)}ms`,
    );
    assert(p95 <= threshold, `${operation} p95 exceeds ${threshold}ms`);
  }
} finally {
  if (room && host)
    await roomRequest(room, { method: 'DELETE', cookie: host }).catch(() => undefined);
}
