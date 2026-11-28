import { randomUUID } from 'node:crypto';
import { PartyCall, CALL_LEASE_MS } from './party.call';

const session = () => ({
  session: randomUUID(),
  pair: null as string | null,
  mic: false,
  camera: false,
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
});
