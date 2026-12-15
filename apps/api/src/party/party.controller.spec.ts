import type { Request, Response } from 'express';
import { PartyController } from './party.controller';
import { PartyService } from './party.service';

describe('PartyController SSE lifecycle', () => {
  afterEach(() => jest.useRealTimers());

  it('keeps the event stream open beyond the former two-minute reconnect limit', async () => {
    jest.useFakeTimers();
    const snapshot = {
      id: 'room',
      revision: 1,
      serverNow: 1,
      playback: { playing: false, position: 0, changedAt: 1, revision: 0 },
    };
    const unsubscribe = jest.fn();
    const stop = jest.fn();
    const party = {
      snapshot: jest.fn().mockResolvedValue(snapshot),
      subscribe: jest.fn().mockReturnValue(unsubscribe),
      onShutdown: jest.fn().mockReturnValue(stop),
    } as unknown as PartyService;
    const controller = new PartyController(party);
    let close!: () => void;
    const responseWrite = jest.fn().mockReturnValue(true);
    const responseEnd = jest.fn();
    const responseStub: Record<string, unknown> = {};
    Object.assign(responseStub, {
      destroyed: false,
      writableEnded: false,
      writableLength: 0,
      writableNeedDrain: false,
      set: jest.fn().mockReturnThis(),
      flushHeaders: jest.fn(),
      write: responseWrite,
      end: responseEnd,
      once: jest.fn((event: string, listener: () => void) => {
        if (event === 'close') close = listener;
        return responseStub;
      }),
    });
    const response = responseStub as unknown as Response;

    await controller.events('room', { headers: {} } as Request, response);
    await jest.advanceTimersByTimeAsync(15_000);
    expect(responseWrite).toHaveBeenCalledWith(': keep-alive\n\n');

    await jest.advanceTimersByTimeAsync(120_000);
    expect(responseEnd).not.toHaveBeenCalled();

    close();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    expect(stop).toHaveBeenCalledTimes(1);
  });
});

describe('PartyController SFU token endpoint', () => {
  it('passes the room-scoped cookie to the authenticated LiveKit token service', async () => {
    const roomId = '550e8400-e29b-41d4-a716-446655440000';
    const secret = 'a'.repeat(43);
    const result = {
      provider: 'livekit',
      url: 'wss://media.example.test',
      room: `mahoura-${roomId}`,
      identity: 'participant-id',
      token: 'signed-token',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    };
    const callToken = jest.fn().mockResolvedValue(result);
    const party = { callToken } as unknown as PartyService;
    const controller = new PartyController(party);

    await expect(
      controller.callToken(roomId, {
        headers: { cookie: `mahoura_room_${roomId}=${secret}` },
      } as Request),
    ).resolves.toEqual(result);

    expect(callToken).toHaveBeenCalledWith(roomId, secret);
  });
});
