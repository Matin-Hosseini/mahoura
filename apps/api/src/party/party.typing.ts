import type { Role } from './party.protocol';

// Ephemeral presence; a lost connection cannot leave a permanent indicator.
export const TYPING_TTL_MS = 4000;
type Entry = { timer: ReturnType<typeof setTimeout>; role: Role };

export class PartyTyping {
  private readonly rooms = new Map<string, Map<string, Entry>>();

  constructor(private readonly notify: (id: string) => void) {}

  snapshot(id: string) {
    const room = this.rooms.get(id);
    const entries = [...(room?.entries() ?? [])];
    return {
      host: entries.some(([, entry]) => entry.role === 'host'),
      guest: entries.some(([, entry]) => entry.role === 'guest'),
      participants: entries.map(([participantId]) => participantId),
    };
  }

  set(id: string, participantId: string, role: Role, typing: boolean, notify = true) {
    const room = this.rooms.get(id) ?? new Map<string, Entry>();
    const previous = room.get(participantId);
    if (previous) clearTimeout(previous.timer);
    if (typing) {
      const timer = setTimeout(() => this.set(id, participantId, role, false), TYPING_TTL_MS);
      timer.unref();
      room.set(participantId, { timer, role });
      this.rooms.set(id, room);
    } else {
      room.delete(participantId);
      if (!room.size) this.rooms.delete(id);
    }
    if (notify && !!previous !== typing) this.notify(id);
  }

  remove(id: string, participantId: string) {
    const room = this.rooms.get(id);
    const entry = room?.get(participantId);
    if (!room || !entry) return;
    clearTimeout(entry.timer);
    room.delete(participantId);
    if (!room.size) this.rooms.delete(id);
    this.notify(id);
  }

  delete(id: string) {
    const room = this.rooms.get(id);
    for (const entry of room?.values() ?? []) clearTimeout(entry.timer);
    this.rooms.delete(id);
  }

  clear() {
    for (const id of this.rooms.keys()) this.delete(id);
  }
}
