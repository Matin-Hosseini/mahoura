import { bufferTransition, holdMs, waitingParticipants } from './party.buffering';

const playing = {
  playing: true,
  changed_at: new Date(1000),
  position: 42,
  buffering_ids: [],
  buffer_again_at: null,
};
const held = {
  ...playing,
  position: 43.5,
  changed_at: new Date(2500 + holdMs),
  buffering_ids: ['first'],
  buffer_again_at: new Date(2500 + holdMs + 15_000),
};

describe('group buffering', () => {
  it('freezes at server time and gives every viewer the same bounded deadline', () => {
    const first = bufferTransition(playing, 2500, 'first', true);
    expect(first).toEqual({
      position: 43.5,
      anchor: held.changed_at,
      ids: ['first'],
      againAt: held.buffer_again_at,
    });
    expect(bufferTransition(held, 4500, 'first', true)).toBeNull();
    expect(bufferTransition(held, 4500, 'second', true)).toEqual({
      ...first,
      ids: ['first', 'second'],
    });
    expect(bufferTransition(held, 4500, 'second', false)).toBeNull();
  });

  it('resumes only when the last waiting member is ready', () => {
    const both = { ...held, buffering_ids: ['first', 'second'] };
    expect(bufferTransition(both, 5200, 'second', false)).toMatchObject({
      anchor: held.changed_at,
      ids: ['first'],
    });
    expect(bufferTransition(held, 5500, 'first', false)).toMatchObject({
      position: 43.5,
      anchor: new Date(5500),
      ids: [],
    });
  });

  it('expires without a release, ignores late reports and bounds repeated stalls', () => {
    const until = held.changed_at.getTime();
    expect(waitingParticipants(held, until - 1)).toEqual(['first']);
    expect(waitingParticipants(held, until)).toEqual([]);
    expect(bufferTransition(held, until + 1, 'first', false)).toBeNull();
    expect(bufferTransition(held, until + 1, 'second', true)).toBeNull();
    expect(bufferTransition(held, until + 15_000, 'second', true)).toMatchObject({
      ids: ['second'],
      position: 58.5,
    });
  });

  it('never resumes or holds a manual pause', () => {
    const paused = { ...held, playing: false };
    expect(bufferTransition(paused, 3000, 'first', false)).toBeNull();
    expect(bufferTransition(paused, 3000, 'second', true)).toBeNull();
  });
});
