import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';

const mode = process.argv[2] ?? 'dev';
assert(['dev', 'prod'].includes(mode), 'Use dev or prod.');
const base = `http://127.0.0.1:${mode === 'dev' ? 3000 : 8080}/api/party/rooms`;

async function call(
  path,
  {
    method = 'GET',
    cookie,
    json,
    body,
    headers = {},
    status = 200,
    signal = AbortSignal.timeout(15000),
  } = {},
) {
  const response = await fetch(`${base}${path}`, {
    method,
    signal,
    headers: {
      ...(cookie ? { Cookie: cookie } : {}),
      ...(json === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...headers,
    },
    body: json === undefined ? body : JSON.stringify(json),
  });
  if (response.status !== status) {
    const error = await response.text();
    if (response.status === 404 && path.endsWith('/playback/buffering')) {
      const source = error.trim() === 'Not found' ? 'Next.js proxy' : 'API or proxy';
      throw new Error(
        `${source} returned 404 for the Phase 4 buffering route. ` +
          (mode === 'dev'
            ? 'Run pnpm docker:dev:refresh to rebuild and recreate web and API, then retry.'
            : 'Rebuild and recreate the production web and API services, then retry.'),
      );
    }
    throw new Error(
      `${method} ${path}: expected ${status}, received ${response.status}: ${error.slice(0, 300)}`,
    );
  }
  return response;
}
const json = async (path, options) => (await call(path, options)).json();
async function playbackCommand(session, payload, { status = 200, expectedRevision } = {}) {
  const revision = expectedRevision ?? (await json(room, { cookie: session })).playback.revision;
  const response = await call(`${room}/playback`, {
    method: 'POST',
    cookie: session,
    json: { ...payload, expectedPlaybackRevision: revision },
    status,
  });
  return status === 200 ? response.json() : response;
}
const cookie = (response) => {
  const value = response.headers.get('set-cookie');
  assert(
    value && /HttpOnly/i.test(value) && /SameSite=Strict/i.test(value),
    'Protected room cookie',
  );
  return value.split(';')[0];
};

function assertSfuCredential(result, roomId, participantId) {
  assert.equal(result.provider, 'livekit');
  assert.match(result.url, /^wss?:\/\//);
  assert.equal(result.room, `mahoura-${roomId}`);
  assert.equal(result.identity, participantId);
  assert(result.expiresAt);
  const parts = result.token.split('.');
  assert.equal(parts.length, 3, 'LiveKit credential is a JWT');
  const claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
  const now = Math.floor(Date.now() / 1000);
  assert.equal(claims.sub, participantId);
  assert.equal(claims.video?.room, result.room);
  assert.equal(claims.video?.roomJoin, true);
  assert.equal(claims.video?.canPublish, true);
  assert.equal(claims.video?.canSubscribe, true);
  assert.equal(claims.video?.canPublishData, false);
  assert(claims.exp > now && claims.exp <= now + 600, 'Short-lived media token');
}

async function waitFor(reader, predicate) {
  const decoder = new TextDecoder();
  let pending = '';
  for (;;) {
    const { done, value } = await reader.read();
    assert(!done, 'SSE ended before expected update');
    pending += decoder.decode(value, { stream: true });
    let end;
    while ((end = pending.indexOf('\n\n')) !== -1) {
      const frame = pending.slice(0, end);
      pending = pending.slice(end + 2);
      const line = frame.split('\n').find((part) => part.startsWith('data: '));
      if (line) {
        const state = JSON.parse(line.slice(6));
        if (predicate(state)) return state;
      }
    }
  }
}

let room;
let host;
let smallRoom;
let smallHost;
let reader;
try {
  await call('', {
    method: 'POST',
    json: { name: 'Invalid Capacity', maxParticipants: 9 },
    status: 400,
  });
  const smallCreated = await call('', {
    method: 'POST',
    json: { name: 'Capacity Smoke', maxParticipants: 2 },
    status: 201,
  });
  const smallId = (await smallCreated.json()).id;
  smallRoom = `/${smallId}`;
  smallHost = cookie(smallCreated);
  const smallInitial = await json(smallRoom, { cookie: smallHost });
  // Fail early if either running service is missing the Phase 4 route.
  const bufferingProbe = { waiting: true, version: 0, expectedPlaybackRevision: 0 };
  await call(`${smallRoom}/playback/buffering`, {
    method: 'POST',
    json: bufferingProbe,
    status: 401,
  });
  await call(`${smallRoom}/playback/buffering`, {
    method: 'POST',
    cookie: smallHost,
    json: bufferingProbe,
    status: 409,
  });
  const mediaEnabled = smallInitial.permissions.groupCall === true;
  if (mediaEnabled) {
    const smallHostMedia = await json(`${smallRoom}/call/token`, {
      method: 'POST',
      cookie: smallHost,
      json: {},
    });
    assertSfuCredential(smallHostMedia, smallId, smallInitial.participantId);
  } else {
    await call(`${smallRoom}/call/token`, {
      method: 'POST',
      cookie: smallHost,
      json: {},
      status: 503,
    });
  }
  const spareInvite = await json(`${smallRoom}/invites`, {
    method: 'POST',
    cookie: smallHost,
    json: { maxUses: 1 },
    status: 201,
  });
  const smallGuestJoin = await call(`${smallRoom}/join`, {
    method: 'POST',
    json: { invite: smallInitial.invite, name: 'Capacity Guest' },
  });
  const smallGuest = cookie(smallGuestJoin);
  const smallGuestState = await json(smallRoom, { cookie: smallGuest });
  if (mediaEnabled) {
    const smallGuestMedia = await json(`${smallRoom}/call/token`, {
      method: 'POST',
      cookie: smallGuest,
      json: {},
    });
    assertSfuCredential(smallGuestMedia, smallId, smallGuestState.participantId);
  } else {
    await call(`${smallRoom}/call/token`, {
      method: 'POST',
      cookie: smallGuest,
      json: {},
      status: 503,
    });
  }
  await call(`${smallRoom}/join`, {
    method: 'POST',
    json: { invite: spareInvite.invite, name: 'Over Capacity' },
    status: 409,
  });
  await call(smallRoom, { method: 'DELETE', cookie: smallHost });
  smallRoom = undefined;
  smallHost = undefined;
  const created = await call('', {
    method: 'POST',
    json: { name: 'Smoke Host', maxParticipants: 8 },
    status: 201,
  });
  room = `/${(await created.json()).id}`;
  host = cookie(created);
  const initial = await json(room, { cookie: host });
  const mediaEnabledForRoom = initial.permissions.groupCall === true;
  assert.equal(mediaEnabledForRoom, mediaEnabled);
  assert.equal(initial.role, 'host');
  assert(initial.invite);
  assert.equal(initial.maxParticipants, 8);
  assert.equal(initial.participants.length, 1);
  assert.equal(initial.participantRole, 'owner');
  await call(room, { status: 401 });
  await call(`${room}/join`, {
    method: 'POST',
    json: { invite: 'wrong', name: 'Intruder' },
    status: 401,
  });
  await call(`${room}/moderation/lock`, {
    method: 'PATCH',
    json: { locked: true },
    status: 401,
  });
  const lockedRoom = await json(`${room}/moderation/lock`, {
    method: 'PATCH',
    cookie: host,
    json: { locked: true },
  });
  assert.equal(lockedRoom.roomLocked, true);
  await call(`${room}/join`, {
    method: 'POST',
    json: { invite: initial.invite, name: 'Locked admission' },
    status: 409,
  });
  const unlockedRoom = await json(`${room}/moderation/lock`, {
    method: 'PATCH',
    cookie: host,
    json: { locked: false },
  });
  assert.equal(unlockedRoom.roomLocked, false);
  assert(unlockedRoom.moderationLog.some((event) => event.action === 'Room locked'));
  const joined = await call(`${room}/join`, {
    method: 'POST',
    json: { invite: initial.invite, name: 'Smoke Guest' },
  });
  const guest = cookie(joined);
  assert.notEqual(guest, host);
  assert.equal((await json(room, { cookie: guest })).role, 'guest');
  // The API mints short-lived LiveKit credentials only for authenticated members.
  await call(`${room}/call/token`, { method: 'POST', json: {}, status: 401 });
  const roomId = room.slice(1);
  if (mediaEnabledForRoom) {
    const hostMedia = await json(`${room}/call/token`, {
      method: 'POST',
      cookie: host,
      json: {},
    });
    const guestMedia = await json(`${room}/call/token`, {
      method: 'POST',
      cookie: guest,
      json: {},
    });
    assertSfuCredential(hostMedia, roomId, initial.participantId);
    assertSfuCredential(guestMedia, roomId, (await json(room, { cookie: guest })).participantId);
    console.log(`${mode}: authenticated LiveKit SFU credentials and room isolation OK.`);
  } else {
    await call(`${room}/call/token`, {
      method: 'POST',
      cookie: host,
      json: {},
      status: 503,
    });
    await call(`${room}/call/token`, {
      method: 'POST',
      cookie: guest,
      json: {},
      status: 503,
    });
    console.log(`${mode}: group media is intentionally disabled without LiveKit configuration.`);
  }

  // Multi-participant membership, invitations and role-based management.
  const moderatorInvite = await json(`${room}/invites`, {
    method: 'POST',
    cookie: host,
    json: { role: 'moderator', maxUses: 1 },
    status: 201,
  });
  const moderatorJoin = await call(`${room}/join`, {
    method: 'POST',
    json: { invite: moderatorInvite.invite, name: 'Smoke Moderator' },
  });
  const moderator = cookie(moderatorJoin);
  await call(`${room}/join`, {
    method: 'POST',
    json: { invite: moderatorInvite.invite, name: 'Reused moderator invite' },
    status: 409,
  });
  const thirdJoin = await call(`${room}/join`, {
    method: 'POST',
    json: { invite: initial.invite, name: 'Third person' },
  });
  const thirdMember = cookie(thirdJoin);
  const multi = await json(room, { cookie: host });
  assert.equal(multi.participants.length, 4);
  assert.equal(multi.permissions.groupCall, mediaEnabledForRoom);
  const guestBeforeModeration = await json(room, { cookie: guest });
  const guestMediaPath = `${room}/participants/${guestBeforeModeration.participantId}/media`;
  const blockMic = { source: 'microphone', allowed: false };
  await call(`${room}/moderation/lock`, {
    method: 'PATCH',
    cookie: guest,
    json: { locked: true },
    status: 403,
  });
  await call(guestMediaPath, { method: 'PATCH', json: blockMic, status: 401 });
  await call(guestMediaPath, {
    method: 'PATCH',
    cookie: thirdMember,
    json: blockMic,
    status: 403,
  });
  await call(`${room}/participants/${initial.participantId}/media`, {
    method: 'PATCH',
    cookie: moderator,
    json: blockMic,
    status: 403,
  });
  const blocked = await json(guestMediaPath, {
    method: 'PATCH',
    cookie: moderator,
    json: blockMic,
  });
  assert.equal(
    blocked.participants.find((person) => person.id === guestBeforeModeration.participantId)
      .mediaPermissions.microphone,
    false,
  );
  const guestAfterModeration = await json(room, { cookie: guest });
  assert.equal(guestAfterModeration.moderationLog.length, 0);
  assert.equal(
    guestAfterModeration.participants.find(
      (person) => person.id === guestBeforeModeration.participantId,
    ).mediaPermissions.microphone,
    false,
  );
  if (mediaEnabledForRoom) {
    const restrictedMedia = await json(`${room}/call/token`, {
      method: 'POST',
      cookie: guest,
      json: {},
    });
    const claims = JSON.parse(Buffer.from(restrictedMedia.token.split('.')[1], 'base64url'));
    assert.equal(claims.video.canPublish, true);
    assert(claims.video.canPublishSources.includes('camera'));
    assert(!claims.video.canPublishSources.includes('microphone'));
  }
  await json(guestMediaPath, {
    method: 'PATCH',
    cookie: host,
    json: { source: 'microphone', allowed: true },
  });
  console.log(`${mode}: room locking, moderation RBAC and media policy OK.`);
  if (mediaEnabledForRoom) {
    const moderatorMedia = await json(`${room}/call/token`, {
      method: 'POST',
      cookie: moderator,
      json: {},
    });
    const thirdMedia = await json(`${room}/call/token`, {
      method: 'POST',
      cookie: thirdMember,
      json: {},
    });
    assertSfuCredential(
      moderatorMedia,
      roomId,
      (await json(room, { cookie: moderator })).participantId,
    );
    assertSfuCredential(
      thirdMedia,
      roomId,
      (await json(room, { cookie: thirdMember })).participantId,
    );
  } else {
    await call(`${room}/call/token`, {
      method: 'POST',
      cookie: moderator,
      json: {},
      status: 503,
    });
    await call(`${room}/call/token`, {
      method: 'POST',
      cookie: thirdMember,
      json: {},
      status: 503,
    });
  }
  assert.equal(
    multi.participants.find((person) => person.name === 'Smoke Moderator').role,
    'moderator',
  );
  assert.equal(
    multi.participants.find((person) => person.name === 'Third person').role,
    'participant',
  );
  await call(`${room}/invites`, {
    method: 'POST',
    cookie: thirdMember,
    json: { maxUses: 1 },
    status: 403,
  });
  await call(`${room}/invites`, {
    method: 'POST',
    cookie: moderator,
    json: { role: 'moderator', maxUses: 1 },
    status: 403,
  });
  const moderatorCreatedInvite = await json(`${room}/invites`, {
    method: 'POST',
    cookie: moderator,
    json: { maxUses: 1 },
    status: 201,
  });
  const fourthJoin = await call(`${room}/join`, {
    method: 'POST',
    json: { invite: moderatorCreatedInvite.invite, name: 'Fourth person' },
  });
  const fourthMember = cookie(fourthJoin);
  const fourthState = await json(room, { cookie: fourthMember });
  assert.equal(fourthState.participants.length, 5);
  if (mediaEnabledForRoom) {
    const fourthMedia = await json(`${room}/call/token`, {
      method: 'POST',
      cookie: fourthMember,
      json: {},
    });
    assertSfuCredential(fourthMedia, roomId, fourthState.participantId);
  } else {
    await call(`${room}/call/token`, {
      method: 'POST',
      cookie: fourthMember,
      json: {},
      status: 503,
    });
  }
  const fourthParticipant = fourthState.participants.find(
    (person) => person.name === 'Fourth person',
  );
  assert(fourthParticipant);
  await json(`${room}/participants/${fourthParticipant.id}/role`, {
    method: 'PATCH',
    cookie: host,
    json: { role: 'moderator' },
  });
  assert.equal((await json(room, { cookie: fourthMember })).participantRole, 'moderator');
  await json(`${room}/participants/${fourthParticipant.id}/role`, {
    method: 'PATCH',
    cookie: host,
    json: { role: 'participant' },
  });
  assert.equal((await json(room, { cookie: fourthMember })).participantRole, 'participant');
  await json(`${room}/participants/${fourthParticipant.id}/media`, {
    method: 'PATCH',
    cookie: host,
    json: { source: 'screenShare', allowed: false },
  });
  const transferred = await json(`${room}/participants/${fourthParticipant.id}/role`, {
    method: 'PATCH',
    cookie: host,
    json: { role: 'owner' },
  });
  const newOwner = transferred.participants.find((person) => person.id === fourthParticipant.id);
  assert.equal(newOwner.mediaPermissions.screenShare, true);
  assert.equal((await json(room, { cookie: host })).participantRole, 'moderator');
  await json(`${room}/participants/${initial.participantId}/role`, {
    method: 'PATCH',
    cookie: fourthMember,
    json: { role: 'owner' },
  });
  assert.equal((await json(room, { cookie: host })).participantRole, 'owner');
  const moderatorState = await json(room, { cookie: moderator });
  const thirdParticipant = moderatorState.participants.find(
    (person) => person.name === 'Third person',
  );
  assert(thirdParticipant);
  await call(`${room}/participants/${thirdParticipant.id}`, {
    method: 'DELETE',
    cookie: moderator,
  });
  await call(room, { cookie: thirdMember, status: 401 });
  await call(`${room}/call/token`, {
    method: 'POST',
    cookie: thirdMember,
    json: {},
    status: 401,
  });
  const revokedInvite = await json(`${room}/invites`, {
    method: 'POST',
    cookie: host,
    json: { maxUses: 1 },
    status: 201,
  });
  await call(`${room}/invites/${revokedInvite.id}`, { method: 'DELETE', cookie: host });
  await call(`${room}/join`, {
    method: 'POST',
    json: { invite: revokedInvite.invite, name: 'Revoked invite user' },
    status: 401,
  });
  await call(`${room}/leave`, { method: 'POST', cookie: fourthMember, json: {} });
  await call(room, { cookie: fourthMember, status: 401 });
  await call(`${room}/video?v=0`, { status: 401 });
  await playbackCommand(guest, { playing: true, position: 0, version: 0 }, { status: 409 });
  await call(`${room}/playback`, {
    method: 'POST',
    json: { playing: true, position: 0, version: 0, expectedPlaybackRevision: 0 },
    status: 401,
  });
  await call(room, { method: 'DELETE', cookie: guest, status: 403 });

  // Synthetic ftyp container header, deliberately not a decodable movie.
  // The smoke test exercises transport and byte ranges, not browser codecs.
  const sample = Buffer.concat([
    Buffer.from([0, 0, 0, 24]),
    Buffer.from('ftypisom'),
    Buffer.alloc(20, 7),
  ]);
  const metadata = {
    name: 'smoke.mp4',
    type: 'video/mp4',
    size: sample.length,
    fingerprint: createHash('sha256')
      .update(Buffer.concat([sample, sample]))
      .digest('hex'),
  };
  await call(`${room}/video`, { method: 'POST', cookie: guest, json: metadata, status: 403 });
  const firstVideo = await json(`${room}/video`, { method: 'POST', cookie: host, json: metadata });
  const firstVideoVersion = firstVideo.video.version;
  const nextSample = Buffer.concat([
    Buffer.from([0, 0, 0, 24]),
    Buffer.from('ftypisom'),
    Buffer.alloc(28, 9),
  ]);
  const nextMetadata = {
    name: 'second-film.mp4',
    type: 'video/mp4',
    size: nextSample.length,
    fingerprint: createHash('sha256')
      .update(Buffer.concat([nextSample, nextSample]))
      .digest('hex'),
  };
  await call(`${room}/video`, {
    method: 'POST',
    cookie: host,
    json: nextMetadata,
    status: 409,
  });
  const put = (offset, body, status = 200, version = firstVideoVersion) =>
    call(`${room}/video?offset=${offset}&v=${version}`, {
      method: 'PUT',
      cookie: host,
      body,
      headers: { 'Content-Type': 'application/octet-stream' },
      status,
    });
  await call(`${room}/video?offset=0`, {
    method: 'PUT',
    cookie: host,
    body: sample.subarray(0, 12),
    headers: { 'Content-Type': 'application/octet-stream' },
    status: 400,
  });
  await put(1, sample.subarray(0, 12), 409);
  await put(0, sample.subarray(0, 12));
  const resume = await json(`${room}/video`, { method: 'POST', cookie: host, json: metadata });
  assert.equal(resume.video.uploaded, 12);
  await put(12, sample.subarray(12));
  // Media access is always fenced by the currently selected film version.
  // The URL is versioned even when the browser requests a byte range.
  await call(`${room}/video`, { cookie: guest, status: 400 });
  const range = await call(`${room}/video?v=${firstVideoVersion}`, {
    cookie: guest,
    headers: { Range: 'bytes=4-7' },
    status: 206,
  });
  assert.equal(range.headers.get('content-range'), `bytes 4-7/${sample.length}`);
  assert.equal(await range.text(), 'ftyp');
  await call(`${room}/video?v=${firstVideoVersion}`, {
    cookie: guest,
    headers: { Range: 'bytes=999-1000' },
    status: 416,
  });
  const head = await call(`${room}/video?v=${firstVideoVersion}`, {
    method: 'HEAD',
    cookie: guest,
  });
  assert.equal(Number(head.headers.get('content-length')), sample.length);
  assert.deepEqual(
    Buffer.from(
      await (await call(`${room}/video?v=${firstVideoVersion}`, { cookie: host })).arrayBuffer(),
    ),
    sample,
  );

  const stream = await call(`${room}/events`, {
    cookie: guest,
    signal: AbortSignal.timeout(process.argv.includes('--sync-timeout') ? 45000 : 30000),
  });
  assert.match(stream.headers.get('content-type'), /text\/event-stream/);
  reader = stream.body.getReader();
  await waitFor(reader, (state) => state.video?.ready);
  await call(`${room}/presence`, { method: 'POST', status: 401 });
  await json(`${room}/presence`, { method: 'POST', cookie: guest, json: {} });
  await call(`${room}/typing`, { method: 'POST', json: { typing: true }, status: 401 });
  await call(`${room}/typing`, {
    method: 'POST',
    cookie: guest,
    json: { typing: 'yes' },
    status: 400,
  });
  await json(`${room}/typing`, { method: 'POST', cookie: guest, json: { typing: true } });
  await waitFor(reader, (state) => state.typing.guest === true);
  await json(`${room}/typing`, { method: 'POST', cookie: guest, json: { typing: false } });
  await waitFor(reader, (state) => state.typing.guest === false);
  await json(`${room}/typing`, { method: 'POST', cookie: guest, json: { typing: true } });
  await waitFor(reader, (state) => state.typing.guest === true);
  await waitFor(reader, (state) => state.typing.guest === false);
  await json(`${room}/typing`, { method: 'POST', cookie: guest, json: { typing: true } });
  await waitFor(reader, (state) => state.typing.guest === true);
  await json(`${room}/chat`, {
    method: 'POST',
    cookie: guest,
    json: { content: 'Hello from guest' },
  });
  await waitFor(
    reader,
    (state) =>
      state.typing.guest === false &&
      state.chat.some(
        (event) => event.content === 'Hello from guest' && event.participant_name === 'Smoke Guest',
      ),
  );
  const firstPlaybackRevision = (await json(room, { cookie: host })).playback.revision;
  await playbackCommand(
    host,
    { playing: true, position: 2, version: firstVideoVersion },
    { expectedRevision: firstPlaybackRevision },
  );
  assert.equal((await json(room, { cookie: host })).playback.revision, firstPlaybackRevision + 1);
  await waitFor(reader, (state) => state.playback.playing && state.playback.position === 2);
  // Two clients submitting against the same playback revision cannot silently
  // overwrite each other; the second stale command receives HTTP 409.
  await playbackCommand(
    guest,
    { playing: false, position: 3, version: firstVideoVersion },
    { status: 409, expectedRevision: firstPlaybackRevision },
  );
  assert.equal((await json(room, { cookie: guest })).playback.position, 2);
  const buffering = (session, waiting, revision, status = 200, version = firstVideoVersion) =>
    call(`${room}/playback/buffering`, {
      method: 'POST',
      cookie: session,
      status,
      json: { waiting, version, expectedPlaybackRevision: revision },
    });
  const activeRevision = firstPlaybackRevision + 1;
  await buffering(undefined, true, activeRevision, 401);
  await buffering(thirdMember, true, activeRevision, 401);
  await buffering(guest, 'true', activeRevision, 400);
  await buffering(guest, true, firstPlaybackRevision, 409);
  await buffering(guest, true, activeRevision, 409, firstVideoVersion + 1);
  await buffering(guest, true, activeRevision);
  const held = await waitFor(reader, (state) => state.playback.buffering.length === 1);
  const guestId = (await json(room, { cookie: guest })).participantId;
  assert.deepEqual(held.playback.buffering, [guestId]);
  assert(held.playback.changedAt > held.serverNow);
  assert(held.playback.position >= 2);
  assert.equal(held.playback.revision, activeRevision);
  await buffering(guest, true, activeRevision);
  assert.equal((await json(room, { cookie: host })).revision, held.revision);
  await buffering(moderator, true, activeRevision);
  const both = await waitFor(reader, (state) => state.playback.buffering.length === 2);
  assert.equal(both.playback.changedAt, held.playback.changedAt);
  await buffering(guest, false, activeRevision);
  const remaining = await json(room, { cookie: host });
  assert.deepEqual(remaining.playback.buffering, [moderatorState.participantId]);
  assert.equal(remaining.playback.position, held.playback.position);
  await call(`${room}/leave`, { method: 'POST', cookie: moderator, json: {} });
  const released = await waitFor(
    reader,
    (state) => !state.playback.buffering.length && state.revision > remaining.revision,
  );
  assert(released.playback.changedAt <= released.serverNow && released.playback.playing);
  assert.equal(released.playback.position, held.playback.position);
  await buffering(guest, true, activeRevision);
  assert.deepEqual((await json(room, { cookie: host })).playback.buffering, []);
  await playbackCommand(guest, {
    playing: false,
    position: 3,
    version: firstVideoVersion,
  });
  await waitFor(reader, (state) => !state.playback.playing && state.playback.position === 3);
  assert.equal((await json(room, { cookie: host })).playback.playing, false);
  await playbackCommand(guest, {
    playing: true,
    position: 8,
    version: firstVideoVersion,
  });
  await waitFor(reader, (state) => state.playback.playing && state.playback.position === 8);
  if (process.argv.includes('--sync-timeout')) {
    const currentRevision = (await json(room, { cookie: host })).playback.revision;
    await buffering(guest, true, currentRevision);
    const stalled = await waitFor(
      reader,
      (state) =>
        state.playback.revision === currentRevision && state.playback.buffering.includes(guestId),
    );
    const deadline = stalled.playback.changedAt;
    assert(deadline > stalled.serverNow && deadline - stalled.serverNow <= 10_000);
    const recovered = await waitFor(
      reader,
      (state) => state.serverNow >= deadline && !state.playback.buffering.length,
    );
    assert.equal(recovered.playback.changedAt, deadline);
    assert.equal(recovered.playback.playing, true);
    assert.equal(recovered.playback.revision, currentRevision);
    assert.equal(recovered.playback.position, stalled.playback.position);
    await buffering(guest, false, currentRevision);
    assert.equal((await json(room, { cookie: host })).playback.changedAt, deadline);
    console.log(`${mode}: group playback recovered after a missing ready report.`);
    await playbackCommand(host, { playing: true, position: 11, version: firstVideoVersion });
  }
  // A manual command wins over the hold. A delayed ready report cannot undo it.
  const secondRevision = (await json(room, { cookie: host })).playback.revision;
  await buffering(guest, true, secondRevision);
  assert.deepEqual((await json(room, { cookie: host })).playback.buffering, [guestId]);
  await playbackCommand(guest, {
    playing: false,
    position: 12,
    version: firstVideoVersion,
  });
  await waitFor(reader, (state) => !state.playback.playing && state.playback.position === 12);
  await buffering(guest, false, secondRevision, 409);
  const paused = (await json(room, { cookie: host })).playback;
  assert.equal(paused.position, 12);
  assert.deepEqual(paused.buffering, []);
  assert.equal(paused.playing, false);
  console.log(`${mode}: group buffering, member departure, cooldown and manual override OK.`);
  await call(`${room}/playback`, {
    method: 'POST',
    cookie: guest,
    json: {
      playing: false,
      position: 0,
      expectedPlaybackRevision: (await json(room, { cookie: guest })).playback.revision,
    },
    status: 400,
  });
  await call(`${room}/playback`, {
    method: 'POST',
    cookie: guest,
    json: { playing: false, position: 0, version: firstVideoVersion },
    status: 400,
  });
  await json(`${room}/reaction`, { method: 'POST', cookie: host, json: { content: '❤️' } });
  await waitFor(reader, (state) => state.reactions.some((event) => event.content === '❤️'));
  assert.equal((await json(room, { cookie: host })).chat.at(-1).content, 'Hello from guest');
  await playbackCommand(host, {
    playing: false,
    position: 32,
    completed: true,
    version: firstVideoVersion,
  });
  await waitFor(reader, (state) => state.video?.completed === true);

  const next = await json(`${room}/video`, {
    method: 'POST',
    cookie: host,
    json: nextMetadata,
  });
  assert.equal(next.video.name, nextMetadata.name);
  assert.equal(next.video.version, firstVideoVersion + 1);
  assert.equal(next.video.completed, false);
  assert.equal(next.video.uploaded, 0);
  await put(0, nextSample, 409);
  await put(0, nextSample, 200, next.video.version);
  await call(`${room}/video?v=${firstVideoVersion}`, { cookie: guest, status: 409 });
  await playbackCommand(
    guest,
    { playing: true, position: 0, version: firstVideoVersion },
    { status: 409 },
  );
  assert.equal((await json(room, { cookie: guest })).playback.playing, false);
  await waitFor(reader, (state) => state.video?.ready && state.video.name === nextMetadata.name);
  const nextRange = await call(`${room}/video?v=${next.video.version}`, {
    cookie: guest,
    headers: { Range: 'bytes=12-12' },
    status: 206,
  });
  assert.deepEqual(Buffer.from(await nextRange.arrayBuffer()), Buffer.from([9]));
  // The queued upload must not disturb the current film or its guest session.
  const queuedMeta = { ...metadata, name: 'queued-third.mp4' };
  const removedMeta = { ...nextMetadata, name: 'queued-fourth.mp4' };
  const queueUrl = `${room}/queue`;
  await call(queueUrl, { method: 'POST', cookie: guest, json: queuedMeta, status: 403 });
  const third = await json(queueUrl, { method: 'POST', cookie: host, json: queuedMeta });
  const fourth = await json(queueUrl, { method: 'POST', cookie: host, json: removedMeta });
  const queuePut = (film, offset, body, session = host, status = 200) =>
    call(`${queueUrl}/${film.id}?offset=${offset}`, {
      method: 'PUT',
      cookie: session,
      body,
      headers: { 'Content-Type': 'application/octet-stream' },
      status,
    });
  const selection = { id: third.id, version: next.video.version };
  await call(`${queueUrl}/select`, { method: 'POST', cookie: guest, json: selection, status: 409 });
  await call(`${queueUrl}/select`, { method: 'POST', json: selection, status: 401 });
  await call(`${queueUrl}/select`, { method: 'POST', cookie: host, json: selection, status: 409 });
  await queuePut(third, 0, sample, guest, 403);
  await queuePut(third, 1, sample.subarray(0, 12), host, 409);
  await queuePut(third, 0, sample.subarray(0, 12));
  const queueResume = await json(queueUrl, { method: 'POST', cookie: host, json: queuedMeta });
  assert.equal(queueResume.id, third.id);
  assert.equal(queueResume.uploaded, 12);
  await queuePut(third, 12, sample.subarray(12));
  await queuePut(fourth, 0, nextSample);
  // Automatic advance must not replace a film that the other viewer has replayed.
  await call(`${queueUrl}/select`, {
    method: 'POST',
    cookie: host,
    json: { ...selection, onlyIfCompleted: true },
    status: 409,
  });
  const queueState = await json(room, { cookie: guest });
  assert.equal(queueState.video.version, next.video.version);
  assert.deepEqual(
    queueState.queue.map((film) => film.id),
    [third.id, fourth.id],
  );
  await waitFor(
    reader,
    (state) =>
      state.queue?.length === 2 && state.queue.every((film) => film.uploaded === film.size),
  );
  await call(`${queueUrl}/move`, {
    method: 'POST',
    cookie: guest,
    json: { id: fourth.id, direction: -1 },
    status: 403,
  });
  const reordered = await json(`${queueUrl}/move`, {
    method: 'POST',
    cookie: host,
    json: { id: fourth.id, direction: -1 },
  });
  assert.deepEqual(
    reordered.queue.map((film) => film.id),
    [fourth.id, third.id],
  );
  await call(`${queueUrl}/${fourth.id}`, { method: 'DELETE', cookie: guest, status: 403 });
  const removed = await json(`${queueUrl}/${fourth.id}`, { method: 'DELETE', cookie: host });
  assert.deepEqual(
    removed.queue.map((film) => film.id),
    [third.id],
  );
  await call(`${queueUrl}/select`, {
    method: 'POST',
    cookie: guest,
    json: { ...selection, version: firstVideoVersion },
    status: 409,
  });
  const promoted = await json(`${queueUrl}/select`, {
    method: 'POST',
    cookie: guest,
    json: selection,
  });
  assert.equal(promoted.video.name, queuedMeta.name);
  assert.equal(promoted.video.version, next.video.version + 1);
  assert.equal(promoted.video.ready, true);
  assert.equal(promoted.playback.playing, false);
  assert.equal(promoted.playback.position, 0);
  assert.equal(promoted.queue.length, 0);
  assert.equal(promoted.chat.at(-1).content, 'Hello from guest');
  await waitFor(
    reader,
    (state) => state.video.version === promoted.video.version && state.queue.length === 0,
  );
  await call(`${room}/video?v=${next.video.version}`, { cookie: guest, status: 409 });
  assert.deepEqual(
    Buffer.from(
      await (
        await call(`${room}/video?v=${promoted.video.version}`, { cookie: guest })
      ).arrayBuffer(),
    ),
    sample,
  );
  // Clock access is authenticated and auto-next is a shared manager setting.
  await call(`${room}/clock`, { status: 401 });
  const clock = await json(`${room}/clock`, { cookie: guest });
  assert(Number.isFinite(clock.serverNow));
  await call(`${room}/playback/auto-next`, {
    method: 'PATCH',
    cookie: guest,
    json: { enabled: false },
    status: 403,
  });
  const disabledAuto = await json(`${room}/playback/auto-next`, {
    method: 'PATCH',
    cookie: host,
    json: { enabled: false },
  });
  assert.equal(disabledAuto.autoNext, false);
  assert.equal((await json(room, { cookie: guest })).autoNext, false);
  const automatic = await json(queueUrl, { method: 'POST', cookie: host, json: removedMeta });
  await queuePut(automatic, 0, nextSample);
  const completed = await playbackCommand(host, {
    playing: false,
    position: 1,
    completed: true,
    version: promoted.video.version,
  });
  assert.equal(completed.video.completed, true);
  assert.equal(completed.video.version, promoted.video.version);
  await json(`${room}/playback/auto-next`, {
    method: 'PATCH',
    cookie: host,
    json: { enabled: true },
  });
  await playbackCommand(host, { playing: false, position: 0, version: promoted.video.version });
  const autoPromoted = await playbackCommand(host, {
    playing: false,
    position: 1,
    completed: true,
    version: promoted.video.version,
  });
  assert.equal(autoPromoted.video.version, promoted.video.version + 1);
  assert.equal(autoPromoted.video.name, removedMeta.name);
  assert.equal(autoPromoted.playback.playing, false);
  assert.equal(autoPromoted.queue.length, 0);

  // Leave one uploaded queued file for the room cleanup path.
  const cleanupFilm = await json(queueUrl, { method: 'POST', cookie: host, json: queuedMeta });
  await queuePut(cleanupFilm, 0, sample);
  await reader.cancel();
  reader = undefined;
  await json(room, { method: 'DELETE', cookie: host });
  await call(room, { cookie: guest, status: 404 });
  room = undefined;
  const mediaStatus = mediaEnabledForRoom
    ? 'authenticated LiveKit SFU tokens'
    : 'media disabled by configuration';
  console.log(
    `${mode}: multi-participant rooms, capacity, reusable and revocable invites, RBAC, participant removal/leave, ${mediaStatus}, versioned media access, upload/resume, sequential films, persistent playlist, reorder/remove, byte ranges, optimistic playback conflicts, shared SSE playback, typing, chat attribution, reactions and cleanup OK.`,
  );
  if (process.argv.includes('--mkv') || process.argv.includes('--hls')) {
    const mkv = Buffer.from(
      await readFile(new URL('../apps/web/e2e/fixtures/sample.mkv.b64', import.meta.url), 'utf8'),
      'base64',
    );
    for (const [mkvSample, valid] of [
      [mkv, true],
      [Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0, 0, 0, 0]), false],
    ]) {
      const created = await call('', {
        method: 'POST',
        json: { name: 'MKV Smoke Host' },
        status: 201,
      });
      host = cookie(created);
      room = `/${(await created.json()).id}`;
      const mkvMetadata = {
        name: 'sample.mkv',
        type: 'video/x-matroska',
        size: mkvSample.length,
        fingerprint: createHash('sha256')
          .update(Buffer.concat([mkvSample, mkvSample]))
          .digest('hex'),
      };
      if (valid) {
        // A queued MKV is converted only after promotion to the active film.
        const queued = await json(`${room}/queue`, {
          method: 'POST',
          cookie: host,
          json: mkvMetadata,
        });
        await json(`${room}/queue/${queued.id}?offset=0`, {
          method: 'PUT',
          cookie: host,
          body: mkvSample,
          headers: { 'Content-Type': 'application/octet-stream' },
        });
        const before = await json(room, { cookie: host });
        assert.equal(before.video, null);
        assert.equal(before.queue[0].uploaded, mkvSample.length);
        await json(`${room}/queue/select`, {
          method: 'POST',
          cookie: host,
          json: { id: queued.id, version: 0 },
        });
      } else {
        const reservation = await json(`${room}/video`, {
          method: 'POST',
          cookie: host,
          json: mkvMetadata,
        });
        await json(`${room}/video?offset=0&v=${reservation.video.version}`, {
          method: 'PUT',
          cookie: host,
          body: mkvSample,
          headers: { 'Content-Type': 'application/octet-stream' },
        });
      }
      const deadline = Date.now() + 60_000;
      let state;
      do {
        state = await json(room, { cookie: host });
        if (state.video.ready || state.video.failed) break;
        await sleep(250);
      } while (Date.now() < deadline);
      assert.equal(state.video.ready, valid, 'MKV readiness');
      assert.equal(state.video.failed, !valid, 'MKV failure state');
      if (valid) {
        const response = await call(`${room}/video?v=${state.video.version}`, {
          cookie: host,
          headers: { Range: 'bytes=4-7' },
          status: 206,
        });
        assert.match(response.headers.get('content-type'), /video\/mp4/);
        assert.equal(await response.text(), 'ftyp');
        if (process.argv.includes('--hls')) {
          const version = state.video.version;
          const preparation = { method: 'POST', json: { version } };
          await call(`${room}/hls`, { ...preparation, status: 401 });
          const joined = await call(`${room}/join`, {
            method: 'POST',
            json: { invite: state.invite, name: 'HLS Smoke Guest' },
          });
          const viewer = cookie(joined);
          await call(`${room}/hls`, { ...preparation, cookie: viewer, status: 403 });
          const before = (await json(room, { cookie: host })).playback.revision;
          await json(`${room}/hls`, { ...preparation, cookie: host });
          let adaptive;
          const hlsDeadline = Date.now() + 120_000;
          do {
            adaptive = await json(room, { cookie: viewer });
            if (['ready', 'failed'].includes(adaptive.video.hlsStatus)) break;
            await sleep(250);
          } while (Date.now() < hlsDeadline);
          assert.equal(adaptive.video.hlsStatus, 'ready', 'HLS readiness');
          assert.equal(adaptive.playback.revision, before, 'HLS preserves playback revision');
          const assetPath = `${room}/hls/${version}`;
          await call(`${assetPath}/master.m3u8`, { status: 401 });
          const master = await call(`${assetPath}/master.m3u8`, { cookie: viewer });
          assert.match(master.headers.get('content-type'), /application\/vnd\.apple\.mpegurl/);
          const manifest = await master.text();
          assert.match(manifest, /low\.m3u8/);
          assert.match(manifest, /high\.m3u8/);
          for (const quality of ['low', 'high']) {
            const playlist = await (
              await call(`${assetPath}/${quality}.m3u8`, { cookie: viewer })
            ).text();
            assert.match(playlist, /#EXT-X-ENDLIST/);
            const segment = playlist.split('\n').find((line) => line.endsWith('.ts'));
            assert(segment);
            await call(`${assetPath}/${segment}`, { status: 401 });
            const bytes = await call(`${assetPath}/${segment}`, { cookie: viewer });
            assert.match(bytes.headers.get('content-type'), /video\/mp2t/);
            assert((await bytes.arrayBuffer()).byteLength > 0);
          }
          console.log(
            `${mode}: HLS readiness, authorization, renditions and playback revision OK.`,
          );
        }
      } else {
        await call(`${room}/video?v=${state.video.version}`, { cookie: host, status: 404 });
      }
      // Both a completed MKV and a failed conversion can be replaced in the same room.
      if (valid) {
        assert(state.video.duration > 0, 'converted film duration is measured by FFprobe');
        const started = await playbackCommand(host, {
          playing: true,
          position: 0,
          scheduled: true,
          version: state.video.version,
        });
        assert(started.playback.changedAt >= started.serverNow - 1000);
        const completionDeadline = Date.now() + Math.ceil(state.video.duration * 1000) + 10_000;
        let finished;
        do {
          finished = await json(room, { cookie: host });
          if (finished.video.completed) break;
          await sleep(250);
        } while (Date.now() < completionDeadline);
        assert.equal(finished.video.completed, true, 'server finishes without an ended event');
        assert.equal(finished.playback.playing, false);
        assert.equal(finished.playback.position, state.video.duration);
      }
      const replacement = await json(`${room}/video`, {
        method: 'POST',
        cookie: host,
        json: metadata,
      });
      assert.equal(replacement.video.version, state.video.version + 1);
      if (valid && process.argv.includes('--hls')) {
        await call(`${room}/hls/${state.video.version}/master.m3u8`, { cookie: host, status: 409 });
        assert.equal(replacement.video.hlsStatus, 'idle');
      }
      await json(`${room}/video?offset=0&v=${replacement.video.version}`, {
        method: 'PUT',
        cookie: host,
        body: sample,
        headers: { 'Content-Type': 'application/octet-stream' },
      });
      assert.equal((await json(room, { cookie: host })).video.ready, true);
      await json(room, { method: 'DELETE', cookie: host });
      await call(room, { cookie: host, status: 404 });
      room = undefined;
    }
    console.log(`${mode}: MKV conversion, MP4 byte ranges and invalid MKV handling OK.`);
  }
} finally {
  if (reader) await reader.cancel().catch(() => undefined);
  if (room && host) await call(room, { method: 'DELETE', cookie: host }).catch(() => undefined);
  if (smallRoom && smallHost)
    await call(smallRoom, { method: 'DELETE', cookie: smallHost }).catch(() => undefined);
}
