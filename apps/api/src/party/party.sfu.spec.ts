import { ServiceUnavailableException } from '@nestjs/common';
import { TrackSource, type RoomServiceClient } from 'livekit-server-sdk';
import { PartySfuService } from './party.sfu';

const config = {
  serverUrl: 'http://livekit:7880',
  publicUrl: 'ws://localhost:7880',
  apiKey: 'devkey',
  apiSecret: 's'.repeat(43),
  tokenTtlSeconds: 60,
};

type MockRoom = { name: string; maxParticipants?: number };
type MockParticipant = { identity: string };
type MockMediaParticipant = { tracks: { source: TrackSource; sid: string; muted: boolean }[] };
type RemoveParticipantOptions = { revokeTokenTs?: bigint };

type RoomServiceMocks = {
  listRooms: jest.Mock<Promise<MockRoom[]>, [string[]?]>;
  createRoom: jest.Mock<Promise<MockRoom>, [unknown]>;
  listParticipants: jest.Mock<Promise<MockParticipant[]>, [string]>;
  removeParticipant: jest.Mock<Promise<void>, [string, string, RemoveParticipantOptions?]>;
  deleteRoom: jest.Mock<Promise<void>, [string]>;
  updateParticipant: jest.Mock<Promise<MockMediaParticipant>, [string, string, unknown]>;
  mutePublishedTrack: jest.Mock<Promise<void>, [string, string, string, boolean]>;
};

function fakeRoomService() {
  const mocks: RoomServiceMocks = {
    listRooms: jest.fn<Promise<MockRoom[]>, [string[]?]>().mockResolvedValue([]),
    createRoom: jest.fn<Promise<MockRoom>, [unknown]>().mockResolvedValue({ name: 'mahoura-room' }),
    listParticipants: jest.fn<Promise<MockParticipant[]>, [string]>().mockResolvedValue([]),
    removeParticipant: jest
      .fn<Promise<void>, [string, string, RemoveParticipantOptions?]>()
      .mockResolvedValue(undefined),
    deleteRoom: jest.fn<Promise<void>, [string]>().mockResolvedValue(undefined),
    updateParticipant: jest
      .fn<Promise<MockMediaParticipant>, [string, string, unknown]>()
      .mockResolvedValue({ tracks: [] }),
    mutePublishedTrack: jest
      .fn<Promise<void>, [string, string, string, boolean]>()
      .mockResolvedValue(undefined),
  };

  return {
    client: mocks as unknown as jest.Mocked<RoomServiceClient>,
    mocks,
  };
}

function decodePayload(token: string) {
  const parts = token.split('.');
  expect(parts).toHaveLength(3);
  const decoded: unknown = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
  if (typeof decoded !== 'object' || decoded === null)
    throw new Error('The access token payload must be an object.');
  return decoded as {
    iss?: string;
    sub?: string;
    exp?: number;
    video?: Record<string, unknown>;
    metadata?: string;
  };
}

describe('PartySfuService', () => {
  it('creates a capacity-limited room and issues a short-lived participant token', async () => {
    const { client: rooms, mocks } = fakeRoomService();
    const sfu = new PartySfuService(config, rooms);
    const issued = await sfu.issueToken('room-id', 8, {
      id: 'participant-id',
      name: 'A participant',
      role: 'moderator',
    });

    expect(mocks.createRoom).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'mahoura-room-id',
        maxParticipants: 8,
        emptyTimeout: 300,
        departureTimeout: 30,
      }),
    );
    expect(issued).toMatchObject({
      provider: 'livekit',
      url: config.publicUrl,
      room: 'mahoura-room-id',
      identity: 'participant-id',
    });

    const payload = decodePayload(issued.token);
    expect(payload.iss).toBe(config.apiKey);
    expect(payload.sub).toBe('participant-id');
    expect(Number(payload.exp)).toBeGreaterThan(Math.floor(Date.now() / 1000));
    expect(Number(payload.exp)).toBeLessThanOrEqual(Math.floor(Date.now() / 1000) + 60);
    expect(payload.video).toMatchObject({
      room: 'mahoura-room-id',
      roomJoin: true,
      canPublish: true,
      canSubscribe: true,
      canPublishData: false,
    });
    expect(payload.metadata).toContain('"role":"moderator"');
  });

  it('issues a listen-only token when all publishing sources are disabled', async () => {
    const { client: rooms } = fakeRoomService();
    const sfu = new PartySfuService(config, rooms);
    const issued = await sfu.issueToken('room-id', 8, {
      id: 'participant-id',
      name: 'Listener',
      role: 'participant',
      mediaPermissions: { microphone: false, camera: false, screenShare: false },
    });
    expect(decodePayload(issued.token).video).toMatchObject({
      canPublish: false,
      canSubscribe: true,
      canPublishData: false,
    });
  });

  it('updates live publishing permissions and mutes disallowed tracks', async () => {
    const { client: rooms, mocks } = fakeRoomService();
    const sfu = new PartySfuService(config, rooms);
    mocks.updateParticipant.mockResolvedValueOnce({
      tracks: [
        { source: TrackSource.MICROPHONE, sid: 'mic', muted: false },
        { source: TrackSource.CAMERA, sid: 'camera', muted: false },
        { source: TrackSource.SCREEN_SHARE_AUDIO, sid: 'screen-audio', muted: false },
      ],
    });
    await sfu.updateMediaPermissions('room-id', 'participant-id', {
      microphone: false,
      camera: true,
      screenShare: false,
    });
    expect(mocks.updateParticipant).toHaveBeenCalledWith('mahoura-room-id', 'participant-id', {
      permission: {
        canPublish: true,
        canPublishSources: [TrackSource.CAMERA],
        canSubscribe: true,
        canPublishData: false,
        canUpdateMetadata: false,
      },
    });
    expect(mocks.mutePublishedTrack.mock.calls).toEqual([
      ['mahoura-room-id', 'participant-id', 'mic', true],
      ['mahoura-room-id', 'participant-id', 'screen-audio', true],
    ]);
  });

  it('accepts offline permission updates but surfaces unexpected SFU failures', async () => {
    const { client: rooms, mocks } = fakeRoomService();
    const sfu = new PartySfuService(config, rooms);
    const policy = { microphone: false, camera: true, screenShare: false };
    mocks.updateParticipant.mockRejectedValueOnce(new Error('participant not found'));
    await expect(
      sfu.updateMediaPermissions('room-id', 'participant-id', policy),
    ).resolves.toBeUndefined();
    mocks.updateParticipant.mockRejectedValueOnce(new Error('network error'));
    await expect(
      sfu.updateMediaPermissions('room-id', 'participant-id', policy),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it('does not recreate an already existing LiveKit room', async () => {
    const { client: rooms, mocks } = fakeRoomService();
    mocks.listRooms.mockResolvedValueOnce([{ name: 'mahoura-room-id', maxParticipants: 4 }]);
    const sfu = new PartySfuService(config, rooms);

    await sfu.issueToken('room-id', 4, {
      id: 'participant-id',
      name: 'Owner',
      role: 'owner',
    });

    expect(mocks.createRoom).not.toHaveBeenCalled();
  });

  it('handles concurrent room creation when another API instance wins the race', async () => {
    const { client: rooms, mocks } = fakeRoomService();
    mocks.listRooms
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ name: 'mahoura-room-id', maxParticipants: 4 }]);
    mocks.createRoom.mockRejectedValueOnce(new Error('already exists'));
    const sfu = new PartySfuService(config, rooms);

    await expect(
      sfu.issueToken('room-id', 4, {
        id: 'participant-id',
        name: 'Owner',
        role: 'owner',
      }),
    ).resolves.toMatchObject({ room: 'mahoura-room-id' });
  });

  it('removes a connected participant and deletes an existing room', async () => {
    const { client: rooms, mocks } = fakeRoomService();
    mocks.listRooms.mockResolvedValue([{ name: 'mahoura-room-id', maxParticipants: 4 }]);
    mocks.listParticipants.mockResolvedValue([{ identity: 'participant-id' }]);
    const sfu = new PartySfuService(config, rooms);

    await sfu.removeParticipant('room-id', 'participant-id');
    await sfu.deleteRoom('room-id');

    const removeParticipantCall = mocks.removeParticipant.mock.calls[0];
    if (removeParticipantCall === undefined) {
      throw new Error('Expected removeParticipant to be called.');
    }
    expect(removeParticipantCall[0]).toBe('mahoura-room-id');
    expect(removeParticipantCall[1]).toBe('participant-id');
    expect(typeof removeParticipantCall[2]?.revokeTokenTs).toBe('bigint');
    expect(mocks.deleteRoom).toHaveBeenCalledWith('mahoura-room-id');
  });

  it('treats a disconnected participant as removed while still requesting token revocation', async () => {
    const { client: rooms, mocks } = fakeRoomService();
    mocks.listRooms.mockResolvedValue([{ name: 'mahoura-room-id', maxParticipants: 4 }]);
    mocks.removeParticipant.mockRejectedValueOnce(new Error('participant does not exist'));
    const sfu = new PartySfuService(config, rooms);

    await expect(sfu.removeParticipant('room-id', 'participant-id')).resolves.toBeUndefined();
    expect(mocks.removeParticipant).toHaveBeenCalledTimes(1);
  });

  it('fails closed when media is requested but LiveKit is not configured', async () => {
    const sfu = new PartySfuService(null);

    expect(sfu.enabled).toBe(false);
    await expect(
      sfu.issueToken('room-id', 8, {
        id: 'participant-id',
        name: 'Owner',
        role: 'owner',
      }),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
  });
});

describe('PartySfuService environment configuration', () => {
  const originalEnvironment = {
    NODE_ENV: process.env.NODE_ENV,
    LIVEKIT_URL: process.env.LIVEKIT_URL,
    LIVEKIT_PUBLIC_URL: process.env.LIVEKIT_PUBLIC_URL,
    LIVEKIT_API_KEY: process.env.LIVEKIT_API_KEY,
    LIVEKIT_API_SECRET: process.env.LIVEKIT_API_SECRET,
    LIVEKIT_TOKEN_TTL_SECONDS: process.env.LIVEKIT_TOKEN_TTL_SECONDS,
  };

  afterEach(() => {
    for (const key of [
      'NODE_ENV',
      'LIVEKIT_URL',
      'LIVEKIT_PUBLIC_URL',
      'LIVEKIT_API_KEY',
      'LIVEKIT_API_SECRET',
      'LIVEKIT_TOKEN_TTL_SECONDS',
    ] as const) {
      const value = originalEnvironment[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it('rejects a LiveKit secret shorter than 32 characters in development', () => {
    process.env.NODE_ENV = 'development';
    process.env.LIVEKIT_URL = 'http://localhost:7880';
    process.env.LIVEKIT_PUBLIC_URL = 'ws://localhost:7880';
    process.env.LIVEKIT_API_KEY = 'devkey';
    process.env.LIVEKIT_API_SECRET = 's'.repeat(31);
    process.env.LIVEKIT_TOKEN_TTL_SECONDS = '60';

    expect(() => new PartySfuService()).toThrow(
      'LIVEKIT_API_SECRET must contain at least 32 characters.',
    );
  });

  it('accepts a 32-character LiveKit secret in development', () => {
    process.env.NODE_ENV = 'development';
    process.env.LIVEKIT_URL = 'http://localhost:7880';
    process.env.LIVEKIT_PUBLIC_URL = 'ws://localhost:7880';
    process.env.LIVEKIT_API_KEY = 'devkey';
    process.env.LIVEKIT_API_SECRET = 's'.repeat(32);
    process.env.LIVEKIT_TOKEN_TTL_SECONDS = '60';

    expect(new PartySfuService().enabled).toBe(true);
  });
});
