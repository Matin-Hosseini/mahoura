import { ServiceUnavailableException } from '@nestjs/common';
import { AccessToken, RoomServiceClient, TrackSource } from 'livekit-server-sdk';
import { defaultMediaPermissions, type MediaPermissions } from './party.moderation';
import type { ParticipantRole } from './party.protocol';

export type PartySfuConfig = {
  serverUrl: string;
  publicUrl: string;
  apiKey: string;
  apiSecret: string;
  tokenTtlSeconds: number;
};

type SfuParticipant = {
  id: string;
  name: string;
  role: ParticipantRole;
  mediaPermissions?: MediaPermissions;
};

type CallToken = {
  provider: 'livekit';
  url: string;
  room: string;
  identity: string;
  token: string;
  expiresAt: string;
};

function configuredUrl(value: string, protocols: string[], label: string) {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error(`${label} must be a valid URL.`);
  }
  if (!protocols.includes(parsed.protocol) || parsed.username || parsed.password)
    throw new Error(`${label} has an unsupported URL or embedded credentials.`);
  return parsed;
}

function readConfig(): PartySfuConfig | undefined {
  const values = [
    process.env.LIVEKIT_URL?.trim() ?? '',
    process.env.LIVEKIT_PUBLIC_URL?.trim() ?? '',
    process.env.LIVEKIT_API_KEY?.trim() ?? '',
    process.env.LIVEKIT_API_SECRET?.trim() ?? '',
  ];
  if (values.every((value) => !value)) return undefined;
  if (values.some((value) => !value))
    throw new Error(
      'LiveKit is partially configured. Set LIVEKIT_URL, LIVEKIT_PUBLIC_URL, LIVEKIT_API_KEY and LIVEKIT_API_SECRET together.',
    );

  const [serverUrl, publicUrl, apiKey, apiSecret] = values as [string, string, string, string];
  configuredUrl(serverUrl, ['http:', 'https:'], 'LIVEKIT_URL');
  const publicParsed = configuredUrl(publicUrl, ['ws:', 'wss:'], 'LIVEKIT_PUBLIC_URL');
  if (apiKey.length < 6) throw new Error('LIVEKIT_API_KEY must contain at least 6 characters.');
  if (apiSecret.length < 32)
    throw new Error('LIVEKIT_API_SECRET must contain at least 32 characters.');
  if (process.env.NODE_ENV === 'production' && publicParsed.protocol !== 'wss:')
    throw new Error('LIVEKIT_PUBLIC_URL must use wss:// in production.');
  if (
    process.env.NODE_ENV === 'production' &&
    ['localhost', '127.0.0.1', '::1'].includes(publicParsed.hostname)
  )
    throw new Error('LIVEKIT_PUBLIC_URL must be publicly reachable in production.');
  const ttl = Number(process.env.LIVEKIT_TOKEN_TTL_SECONDS ?? 60);
  if (!Number.isSafeInteger(ttl) || ttl < 60 || ttl > 600)
    throw new Error('LIVEKIT_TOKEN_TTL_SECONDS must be an integer from 60 to 600.');

  return { serverUrl, publicUrl, apiKey, apiSecret, tokenTtlSeconds: ttl };
}

function publishingPermissions(media: MediaPermissions) {
  const sources: TrackSource[] = [];
  if (media.microphone) sources.push(TrackSource.MICROPHONE);
  if (media.camera) sources.push(TrackSource.CAMERA);
  if (media.screenShare) sources.push(TrackSource.SCREEN_SHARE, TrackSource.SCREEN_SHARE_AUDIO);
  return {
    canPublish: sources.length > 0,
    canPublishSources: sources,
    canSubscribe: true,
    canPublishData: false,
  };
}

function roomName(roomId: string) {
  return `mahoura-${roomId}`;
}

function notFound(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return /not[_ ]found|does not exist|participant.*not.*exist/i.test(message);
}

/**
 * Server-side adapter for the SFU. Room membership remains authoritative in
 * PostgreSQL; LiveKit receives only short-lived media credentials and room
 * lifecycle commands. The API secret is never returned to the browser.
 */
export class PartySfuService {
  private readonly config?: PartySfuConfig;
  private readonly rooms?: RoomServiceClient;

  constructor(
    config: PartySfuConfig | null | undefined = readConfig(),
    client?: RoomServiceClient,
  ) {
    this.config = config ?? undefined;
    if (this.config) {
      this.rooms =
        client ??
        new RoomServiceClient(this.config.serverUrl, this.config.apiKey, this.config.apiSecret);
    }
  }

  get enabled() {
    return !!this.config && !!this.rooms;
  }

  private unavailable() {
    return new ServiceUnavailableException('The group media service is unavailable.');
  }

  private requireConfig() {
    if (!this.config || !this.rooms) throw this.unavailable();
    return { config: this.config, rooms: this.rooms };
  }

  private async ensureRoom(id: string, maxParticipants: number) {
    const { rooms } = this.requireConfig();
    const name = roomName(id);
    try {
      const existing = await rooms.listRooms([name]);
      if (existing.length) {
        if (existing[0]?.maxParticipants !== maxParticipants)
          throw new Error('Existing LiveKit room capacity does not match the Watch Party room.');
        return name;
      }
      try {
        await rooms.createRoom({
          name,
          maxParticipants,
          emptyTimeout: 300,
          departureTimeout: 30,
          metadata: JSON.stringify({ application: 'mahoura', roomId: id }),
        });
      } catch (error) {
        // Concurrent first joins can race to create the same SFU room.
        const raced = await rooms.listRooms([name]).catch(() => []);
        if (!raced.length) throw error;
        if (raced[0]?.maxParticipants !== maxParticipants)
          throw new Error('Concurrent LiveKit room was created with a different capacity.');
      }
      return name;
    } catch {
      // Keep SDK/network details out of the public API response.
      throw this.unavailable();
    }
  }

  async issueToken(
    roomId: string,
    maxParticipants: number,
    participant: SfuParticipant,
  ): Promise<CallToken> {
    const { config } = this.requireConfig();
    const name = await this.ensureRoom(roomId, maxParticipants);
    const now = Math.floor(Date.now() / 1000);
    const expiresAt = new Date((now + config.tokenTtlSeconds) * 1000).toISOString();
    try {
      const access = new AccessToken(config.apiKey, config.apiSecret, {
        identity: participant.id,
        name: participant.name,
        ttl: config.tokenTtlSeconds,
        metadata: JSON.stringify({
          application: 'mahoura',
          roomId,
          participantId: participant.id,
          role: participant.role,
        }),
        attributes: {
          application: 'mahoura',
          roomId,
          participantId: participant.id,
          role: participant.role,
        },
      });
      access.addGrant({
        roomJoin: true,
        room: name,
        ...publishingPermissions(participant.mediaPermissions ?? defaultMediaPermissions),
      });
      return {
        provider: 'livekit',
        url: config.publicUrl,
        room: name,
        identity: participant.id,
        token: await access.toJwt(),
        expiresAt,
      };
    } catch {
      throw this.unavailable();
    }
  }

  async updateMediaPermissions(roomId: string, participantId: string, media: MediaPermissions) {
    if (!this.enabled) return;
    const { rooms } = this.requireConfig();
    try {
      const permission = publishingPermissions(media);
      const name = roomName(roomId);
      const participant = await rooms.updateParticipant(name, participantId, {
        permission: { ...permission, canUpdateMetadata: false },
      });
      // Some server versions may leave a disallowed track present during a permission update.
      for (const track of participant.tracks) {
        if (track.muted || permission.canPublishSources.includes(track.source)) continue;
        try {
          await rooms.mutePublishedTrack(name, participantId, track.sid, true);
        } catch (error) {
          if (!notFound(error)) throw error;
        }
      }
    } catch (error) {
      // An offline member receives the persisted policy on their next token request.
      if (notFound(error)) return;
      throw this.unavailable();
    }
  }

  async removeParticipant(roomId: string, participantId: string) {
    if (!this.enabled) return;
    const { rooms } = this.requireConfig();
    const name = roomName(roomId);
    try {
      const existing = await rooms.listRooms([name]);
      if (!existing.length) return;
      // Cloud uses this cutoff to revoke previously issued tokens immediately.
      // Self-hosted LiveKit ignores token revocation; short initial TTLs reduce
      // the stale-token window, though server-refreshed tokens may live longer.
      const revokeTokenTs = BigInt(Math.floor(Date.now() / 1000) + 1);
      await rooms.removeParticipant(name, participantId, { revokeTokenTs });
    } catch (error) {
      if (notFound(error)) return;
      throw this.unavailable();
    }
  }

  async deleteRoom(roomId: string) {
    if (!this.enabled) return;
    const { rooms } = this.requireConfig();
    const name = roomName(roomId);
    try {
      const existing = await rooms.listRooms([name]);
      if (!existing.length) return;
      const participants = await rooms.listParticipants(name);
      const revokeTokenTs = BigInt(Math.floor(Date.now() / 1000) + 1);
      for (const participant of participants) {
        try {
          await rooms.removeParticipant(name, participant.identity, { revokeTokenTs });
        } catch (error) {
          if (!notFound(error)) throw error;
        }
      }
      await rooms.deleteRoom(name);
    } catch (error) {
      if (notFound(error)) return;
      throw this.unavailable();
    }
  }
}

export { roomName as partySfuRoomName };
