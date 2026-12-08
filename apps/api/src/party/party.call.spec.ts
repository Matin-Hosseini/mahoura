import { createHmac, randomUUID } from 'node:crypto';
import { PartyCall, CALL_LEASE_MS, callIceServers } from './party.call';

const session = () => ({
  session: randomUUID(),
  pair: null as string | null,
  mic: false,
  camera: false,
  restartRequested: false,
  description: null,
  candidates: [],
});

describe('PartyCall', () => {
  it('relays only the partner signal and isolates room generations', () => {
    const calls = new PartyCall();
    const host = session();
    const guest = session();
    expect(calls.exchange('a', 'host', host, 0).pair).toBeNull();
    const paired = calls.exchange('a', 'guest', guest, 1);
    expect(paired.pair).toBeTruthy();
    const offer = { type: 'offer', sdp: 'v=0\r\n' };
    calls.exchange('a', 'host', { ...host, pair: paired.pair, description: offer, mic: true }, 2);
    const reply = calls.exchange('a', 'guest', { ...guest, pair: paired.pair }, 3);
    expect(reply.peer).toMatchObject({ description: offer, mic: true });
    expect(calls.exchange('b', 'guest', session(), 3).peer).toBeNull();
    calls.exchange('a', 'guest', { session: guest.session, leave: true }, 4);
    const newGuest = session();
    const next = calls.exchange('a', 'guest', newGuest, 5);
    expect(next.pair).not.toBe(paired.pair);
    calls.exchange('a', 'host', { ...host, pair: paired.pair, description: offer }, 6);
    expect(
      calls.exchange('a', 'guest', { ...newGuest, pair: next.pair }, 7).peer?.description,
    ).toBeNull();
  });

  it('expires leases and rejects another tab without taking over', () => {
    const calls = new PartyCall();
    const host = session();
    calls.exchange('a', 'host', host, 0);
    expect(() => calls.exchange('a', 'host', session(), 1)).toThrow('another tab');
    calls.exchange('a', 'host', { session: randomUUID(), leave: true }, 2);
    expect(calls.presence('a', 3).host).toBe(true);
    expect(calls.presence('a', CALL_LEASE_MS).host).toBe(false);
    expect(calls.exchange('a', 'host', session(), CALL_LEASE_MS).pair).toBeNull();
    calls.delete('a');
    expect(calls.presence('a', CALL_LEASE_MS)).toEqual({ host: false, guest: false });
  });

  it('rejects role-inappropriate SDP and oversized or malformed signals', () => {
    const calls = new PartyCall();
    const host = session();
    expect(() =>
      calls.exchange('a', 'host', { ...host, description: { type: 'answer', sdp: 'v=0' } }),
    ).toThrow();
    expect(() =>
      calls.exchange('a', 'host', { ...host, candidates: Array(49).fill({}) }),
    ).toThrow();
    expect(() => calls.exchange('a', 'host', { ...host, camera: 'yes' })).toThrow();
    expect(calls.presence('a')).toEqual({ host: false, guest: false });
  });

  it('relays a guest ICE restart request to the host exactly as room signaling state', () => {
    const calls = new PartyCall();
    const host = session();
    const guest = session();
    calls.exchange('a', 'host', host, 0);
    const pair = calls.exchange('a', 'guest', guest, 1).pair;
    expect(pair).toBeTruthy();

    const requested = calls.exchange('a', 'guest', { ...guest, pair, restartRequested: true }, 2);
    expect(requested.peer?.restartRequested).toBe(false);

    const hostReply = calls.exchange('a', 'host', { ...host, pair }, 3);
    expect(hostReply.peer?.restartRequested).toBe(true);

    calls.exchange('a', 'host', { ...host, pair, restartRequested: false }, 4);
    expect(calls.exchange('a', 'guest', { ...guest, pair }, 5).peer?.restartRequested).toBe(false);
  });

  it('issues session-scoped, expiring Coturn REST credentials when a shared secret is configured', () => {
    const previous = {
      urls: process.env.PARTY_CALL_TURN_URL,
      secret: process.env.PARTY_CALL_TURN_SECRET,
      username: process.env.PARTY_CALL_TURN_USERNAME,
      password: process.env.PARTY_CALL_TURN_PASSWORD,
      ttl: process.env.PARTY_CALL_TURN_TTL_SECONDS,
      stun: process.env.PARTY_CALL_STUN_URL,
    };
    try {
      process.env.PARTY_CALL_STUN_URL = 'stun:stun.example.test:3478';
      process.env.PARTY_CALL_TURN_URL = 'turn:turn.example.test:3478,turns:turn.example.test:5349';
      process.env.PARTY_CALL_TURN_SECRET = 'test-shared-secret-that-is-at-least-32-bytes';
      process.env.PARTY_CALL_TURN_TTL_SECONDS = '600';
      delete process.env.PARTY_CALL_TURN_USERNAME;
      delete process.env.PARTY_CALL_TURN_PASSWORD;

      const now = 1_800_000_000_000;
      const config = callIceServers('room-123', 'session-456', now);
      const turn = config.iceServers[1];
      const expectedUsername = `${Math.floor(now / 1000) + 600}:room-123:session-456`;
      const expectedCredential = createHmac('sha1', 'test-shared-secret-that-is-at-least-32-bytes')
        .update(expectedUsername)
        .digest('base64');

      expect(config.iceTransportPolicy).toBe('all');
      expect(config.iceServers[0]).toEqual({ urls: ['stun:stun.example.test:3478'] });
      expect(turn).toEqual({
        urls: ['turn:turn.example.test:3478', 'turns:turn.example.test:5349'],
        username: expectedUsername,
        credential: expectedCredential,
      });
    } finally {
      for (const [key, value] of Object.entries({
        PARTY_CALL_TURN_URL: previous.urls,
        PARTY_CALL_TURN_SECRET: previous.secret,
        PARTY_CALL_TURN_USERNAME: previous.username,
        PARTY_CALL_TURN_PASSWORD: previous.password,
        PARTY_CALL_TURN_TTL_SECONDS: previous.ttl,
        PARTY_CALL_STUN_URL: previous.stun,
      })) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });
});
