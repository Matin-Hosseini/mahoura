import { describe, expect, it } from 'vitest';
import { RoomClock } from './room-clock';

describe('RoomClock', () => {
  it('uses the round-trip midpoint instead of the receive time', () => {
    const clock = new RoomClock();
    expect(clock.add(100, 300, 10_200)).toBe(true);
    expect(clock.now(400, 0)).toBe(10_400);
  });

  it('subtracts the measured server processing interval', () => {
    const clock = new RoomClock();
    expect(clock.add(100, 300, 10_260, 10_140)).toBe(true);
    expect(clock.now(400, 0)).toBe(10_400);
    expect(clock.add(400, 420, 10_500, 10_400)).toBe(false);
  });

  it('prefers a low RTT sample and rejects slow or invalid probes', () => {
    const clock = new RoomClock();
    clock.add(100, 120, 10_110);
    clock.add(200, 1500, 10_100);
    expect(clock.add(2000, 5000, 15_000)).toBe(false);
    expect(clock.add(2000, 1999, 15_000)).toBe(false);
    expect(clock.add(2000, 2100, NaN)).toBe(false);
    expect(clock.now(1600, 0)).toBe(11_600);
  });

  it('falls back after samples expire or reconnect resets the estimator', () => {
    const clock = new RoomClock();
    expect(clock.now(1, 2000)).toBe(2000);
    clock.add(100, 120, 10_110);
    expect(clock.now(60_121, 71_000)).toBe(71_000);
    clock.reset();
    expect(clock.now(400, 4000)).toBe(4000);
  });
});
