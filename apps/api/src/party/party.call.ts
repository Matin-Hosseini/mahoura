import { BadRequestException, ConflictException } from '@nestjs/common';
import { createHmac, randomUUID } from 'node:crypto';
import { validId, type Role } from './party.protocol';

export const CALL_LEASE_MS = 45_000;
const MAX_CANDIDATES = 48;
type Description = { type: 'offer' | 'answer'; sdp: string };
type Candidate = { candidate: string; sdpMid: string | null; sdpMLineIndex: number | null };
type Participant = {
  session: string;
  expires: number;
  mic: boolean;
  camera: boolean;
  restartRequested: boolean;
  description: Description | null;
  candidates: Candidate[];
};
type Call = Partial<Record<Role, Participant>> & { pair: string | null };
const other = (role: Role): Role => (role === 'host' ? 'guest' : 'host');

function invalid(): never {
  throw new BadRequestException('Invalid call signal.');
}
function description(value: unknown, role: Role): Description | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'object') return invalid();
  const data = value as Record<string, unknown>;
  const type = role === 'host' ? 'offer' : 'answer';
  if (
    data.type !== type ||
    typeof data.sdp !== 'string' ||
    data.sdp.length > 32_768 ||
    !data.sdp.startsWith('v=0')
  )
    return invalid();
  return { type, sdp: data.sdp };
}
function candidates(value: unknown): Candidate[] {
  if (!Array.isArray(value) || value.length > MAX_CANDIDATES) return invalid();
  return value.map((item: unknown) => {
    if (!item || typeof item !== 'object') return invalid();
    const data = item as Record<string, unknown>;
    if (
      typeof data.candidate !== 'string' ||
      !data.candidate.startsWith('candidate:') ||
      data.candidate.length > 1024 ||
      !(data.sdpMid === null || (typeof data.sdpMid === 'string' && data.sdpMid.length <= 32)) ||
      !(
        data.sdpMLineIndex === null ||
        (typeof data.sdpMLineIndex === 'number' &&
          Number.isInteger(data.sdpMLineIndex) &&
          data.sdpMLineIndex >= 0 &&
          data.sdpMLineIndex <= 8)
      ) ||
      (data.sdpMid === null && data.sdpMLineIndex === null)
    )
      return invalid();
    return { candidate: data.candidate, sdpMid: data.sdpMid, sdpMLineIndex: data.sdpMLineIndex };
  });
}

// Only signaling is kept here. No microphone or camera media reaches NestJS.
// A pair ID fences signals from old tabs, expired sessions and API restarts.
export class PartyCall {
  private readonly rooms = new Map<string, Call>();

  private resetPair(call: Call) {
    call.pair = call.host && call.guest ? randomUUID() : null;
    for (const role of ['host', 'guest'] as const) {
      const participant = call[role];
      if (participant) {
        participant.description = null;
        participant.candidates = [];
        participant.restartRequested = false;
      }
    }
  }

  private live(id: string, now: number) {
    const call = this.rooms.get(id);
    if (!call) return undefined;
    let changed = false;
    for (const role of ['host', 'guest'] as const) {
      const participant = call[role];
      if (participant && participant.expires <= now) {
        delete call[role];
        changed = true;
      }
    }
    if (changed) this.resetPair(call);
    if (!call.host && !call.guest) {
      this.rooms.delete(id);
      return undefined;
    }
    return call;
  }

  presence(id: string, now = Date.now()) {
    const call = this.live(id, now);
    return { host: !!call?.host, guest: !!call?.guest };
  }

  exchange(id: string, role: Role, body: Record<string, unknown>, now = Date.now()) {
    const session = body.session;
    if (typeof session !== 'string' || !validId(session)) return invalid();
    let call = this.live(id, now);
    if (body.leave === true) {
      if (call?.[role]?.session === session) {
        delete call[role];
        this.resetPair(call);
        if (!call.host && !call.guest) this.rooms.delete(id);
      }
      return { pair: null, peer: null };
    }
    if (
      typeof body.mic !== 'boolean' ||
      typeof body.camera !== 'boolean' ||
      (body.restartRequested !== undefined && typeof body.restartRequested !== 'boolean') ||
      !(body.pair === null || (typeof body.pair === 'string' && validId(body.pair)))
    )
      return invalid();
    const sdp = description(body.description, role);
    const ice = candidates(body.candidates);
    if (ice.length && !sdp) return invalid();
    if (call?.[role] && call[role]?.session !== session)
      throw new ConflictException('A call is already open in another tab. Leave it first.');
    if (!call) {
      call = { pair: null };
      this.rooms.set(id, call);
    }
    let participant = call[role];
    if (!participant) {
      participant = {
        session,
        expires: now + CALL_LEASE_MS,
        mic: false,
        camera: false,
        restartRequested: false,
        description: null,
        candidates: [],
      };
      call[role] = participant;
      this.resetPair(call);
    }
    participant.expires = now + CALL_LEASE_MS;
    participant.mic = body.mic;
    participant.camera = body.camera;
    participant.restartRequested = body.restartRequested === true;
    if (call.pair && body.pair === call.pair) {
      participant.description = sdp;
      participant.candidates = ice;
    }
    const peer = call[other(role)];
    return {
      pair: call.pair,
      peer: peer
        ? {
            mic: peer.mic,
            camera: peer.camera,
            restartRequested: peer.restartRequested,
            description: peer.description,
            candidates: peer.candidates,
          }
        : null,
    };
  }

  sweep(now = Date.now()) {
    for (const id of this.rooms.keys()) this.live(id, now);
  }
  delete(id: string) {
    this.rooms.delete(id);
  }
  clear() {
    this.rooms.clear();
  }
}

// TURN credentials are intentionally delivered only to authenticated room members.
// When a shared secret is configured, issue Coturn REST API credentials with a
// bounded lifetime instead of exposing a reusable static TURN password.
export function callIceServers(roomId: string, sessionId: string, now = Date.now()) {
  const stun = (process.env.PARTY_CALL_STUN_URL ?? 'stun:stun.l.google.com:19302')
    .split(',')
    .map((url) => url.trim())
    .filter(Boolean);
  const servers: { urls: string[]; username?: string; credential?: string }[] = [];
  if (stun.length) servers.push({ urls: stun });
  const {
    PARTY_CALL_TURN_URL: urls,
    PARTY_CALL_TURN_USERNAME: username,
    PARTY_CALL_TURN_PASSWORD: credential,
    PARTY_CALL_TURN_SECRET: sharedSecret,
  } = process.env;
  const turnUrls = (urls ?? '')
    .split(',')
    .map((url) => url.trim())
    .filter(Boolean);
  if (turnUrls.length && sharedSecret) {
    if (sharedSecret.length < 32)
      throw new Error('PARTY_CALL_TURN_SECRET must contain at least 32 characters.');
    const configuredTtl = Number(process.env.PARTY_CALL_TURN_TTL_SECONDS ?? 3600);
    if (!Number.isSafeInteger(configuredTtl) || configuredTtl < 60 || configuredTtl > 86_400)
      throw new Error('PARTY_CALL_TURN_TTL_SECONDS must be an integer from 60 to 86400.');
    const turnUsername = `${Math.floor(now / 1000) + configuredTtl}:${roomId}:${sessionId}`;
    const turnCredential = createHmac('sha1', sharedSecret).update(turnUsername).digest('base64');
    servers.push({ urls: turnUrls, username: turnUsername, credential: turnCredential });
  } else if (turnUrls.length && username && credential) {
    // Backward compatibility for existing deployments. Prefer the shared-secret
    // mode above because these static credentials are reusable until rotated.
    servers.push({ urls: turnUrls, username, credential });
  }

  const configuredPolicy = process.env.PARTY_CALL_ICE_TRANSPORT_POLICY;
  const iceTransportPolicy = configuredPolicy === 'relay' ? 'relay' : 'all';
  return { iceServers: servers, iceTransportPolicy };
}
