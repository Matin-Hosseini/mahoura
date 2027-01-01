import { PartyLimits } from './party-limits';

describe('PartyLimits', () => {
  it('limits requests and restores capacity after the window', () => {
    let now = 0;
    const limits = new PartyLimits(() => now);
    expect(limits.take('create', 2)).toBe(true);
    expect(limits.take('create', 2)).toBe(true);
    expect(limits.take('create', 2)).toBe(false);
    now = 60_000;
    expect(limits.take('create', 2)).toBe(true);
  });

  it('bounds simultaneous streams and releases each exactly once', () => {
    const limits = new PartyLimits();
    const first = limits.openStream(['room', 'member'], [2, 1]);
    expect(first).toBeDefined();
    expect(limits.openStream(['room', 'member'], [2, 1])).toBeUndefined();
    first?.();
    first?.();
    expect(limits.openStream(['room', 'member'], [2, 1])).toBeDefined();
  });
});
