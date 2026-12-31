export type PartyEvent = {
  id: string;
  role: 'host' | 'guest';
  content: string;
  created_at: string;
  participant_id: string | null;
  participant_name: string | null;
};
export type MediaPermissions = {
  microphone: boolean;
  camera: boolean;
  screenShare: boolean;
};
export type Snapshot = {
  id: string;
  role: 'host' | 'guest';
  participantId: string;
  participantRole: 'owner' | 'moderator' | 'participant';
  permissions: {
    manageMedia: boolean;
    manageParticipants: boolean;
    createInvites: boolean;
    closeRoom: boolean;
    groupCall: boolean;
  };
  roomLocked?: boolean;
  moderationLog?: {
    id: string;
    actorName: string;
    targetName: string | null;
    action: string;
    createdAt: string;
  }[];
  participants: {
    id: string;
    name: string;
    role: 'owner' | 'moderator' | 'participant';
    joinedAt: string;
    mediaPermissions?: MediaPermissions;
  }[];
  maxParticipants: number;
  invites: {
    id: string;
    role: 'moderator' | 'participant';
    maxUses: number;
    uses: number;
    expiresAt: string;
    revoked: boolean;
  }[];
  hostName: string;
  guestName: string | null;
  revision: number;
  videoVersion?: number;
  autoNext?: boolean;
  expiresAt: string;
  serverNow: number;
  invite?: string;
  video: {
    name: string;
    version: number;
    completed: boolean;
    duration?: number | null;
    size: number;
    uploaded: number;
    ready: boolean;
    processing: boolean;
    failed: boolean;
    hlsStatus?: 'idle' | 'queued' | 'processing' | 'ready' | 'failed';
  } | null;
  queue: { id: string; name: string; type: string; size: number; uploaded: number }[];
  playback: {
    buffering?: string[];
    playing: boolean;
    position: number;
    changedAt: number;
    revision: number;
  };
  chat: PartyEvent[];
  reactions: PartyEvent[];
  typing: { host: boolean; guest: boolean; participants: string[] };
};
export const emojis = ['❤️', '😂', '😍', '😮', '👏', '🥺'];
export function videoType(name: string) {
  if (/\.mp4$/i.test(name)) return 'video/mp4';
  if (/\.webm$/i.test(name)) return 'video/webm';
  if (/\.mkv$/i.test(name)) return 'video/x-matroska';
  return '';
}
export const chunkSize = 4 * 1024 * 1024;
export const roomPath = (id: string) => `/api/party/rooms/${id}`;

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export async function api<T>(
  path: string,
  method = 'GET',
  body?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  const request = (payload: unknown) =>
    fetch(path, {
      method,
      cache: 'no-store',
      signal,
      ...(payload === undefined
        ? {}
        : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }),
    });
  let response = await request(body);
  if (
    response.status === 403 &&
    path === '/api/party/rooms' &&
    method === 'POST' &&
    body !== null &&
    typeof body === 'object' &&
    typeof window !== 'undefined'
  ) {
    const creationKey = window.prompt('Enter the room creation access key.');
    if (creationKey) response = await request({ ...body, creationKey });
  }
  if (!response.ok) {
    let message = `Request failed (${response.status}).`;
    try {
      const error = (await response.json()) as { message?: string };
      if (typeof error.message === 'string') message = error.message;
    } catch {
      /* Proxy errors may not be JSON. */
    }
    throw new ApiError(message, response.status);
  }
  return (await response.json()) as T;
}
export function targetPosition(state: Snapshot['playback'], serverNow: number, duration: number) {
  const target =
    state.position + (state.playing ? Math.max(0, serverNow - state.changedAt) / 1000 : 0);
  return Math.max(0, Math.min(Number.isFinite(duration) ? duration : target, target));
}
export function clock(seconds: number) {
  const total = Math.floor(Number.isFinite(seconds) ? Math.max(0, seconds) : 0);
  const m = Math.floor(total / 60);
  const secondsPart = String(total % 60).padStart(2, '0');
  return m >= 60
    ? `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}:${secondsPart}`
    : `${m}:${secondsPart}`;
}

// A small first/last sample prevents accidental resume with a different file of the same size.
// This is an identity hint, not a full-file integrity checksum.
export async function videoFingerprint(file: File) {
  if (!globalThis.crypto?.subtle) throw new Error('Video upload requires localhost or HTTPS.');
  const sampleSize = 64 * 1024;
  const first = await file.slice(0, sampleSize).arrayBuffer();
  const last = await file.slice(Math.max(0, file.size - sampleSize)).arrayBuffer();
  const sample = new Uint8Array(first.byteLength + last.byteLength);
  sample.set(new Uint8Array(first));
  sample.set(new Uint8Array(last), first.byteLength);
  const hash = await crypto.subtle.digest('SHA-256', sample);
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('');
}
