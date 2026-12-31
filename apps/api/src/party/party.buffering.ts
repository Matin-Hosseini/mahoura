// A future playback anchor freezes the room clock until the deadline. No
// process-local timer is needed to recover from a lost client or an API restart.
export const holdMs = 10_000;
const cooldownMs = 15_000;

type RoomClock = {
  playing: boolean;
  position: number;
  changed_at: Date;
  buffering_ids: string[];
  buffer_again_at: Date | null;
};

export function waitingParticipants(room: RoomClock, now: number) {
  return room.playing && room.changed_at.getTime() > now ? room.buffering_ids : [];
}

export function bufferTransition(room: RoomClock, now: number, id: string, waiting: boolean) {
  const ids = waitingParticipants(room, now);
  if (!room.playing || ids.includes(id) === waiting) return null;
  // A scheduled start is not a buffering hold. A stale waiting event must not
  // replace the planned future anchor before playback has begun.
  if (!ids.length && now < room.changed_at.getTime()) return null;
  if (waiting && !ids.length) {
    if (room.buffer_again_at && room.buffer_again_at.getTime() > now) return null;
    const elapsed = Math.max(0, now - room.changed_at.getTime()) / 1000;
    return {
      ids: [id],
      position: room.position + elapsed,
      anchor: new Date(now + holdMs),
      againAt: new Date(now + holdMs + cooldownMs),
    };
  }
  const remaining = waiting ? [...ids, id] : ids.filter((entry) => entry !== id);
  return {
    ids: remaining,
    position: room.position,
    anchor: remaining.length ? room.changed_at : new Date(now),
    againAt: room.buffer_again_at,
  };
}
