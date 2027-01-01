import { PartyPlaybackService } from './party.playback-service';
import { PartyAccess } from './party.access';
import type { PartyDatabase } from './party.database';
import type { PartyEvents } from './party.events';
import type { PartyMediaAssets } from './party.media-assets';

describe('playback service completion', () => {
  it('commits server completion and only then notifies the room', async () => {
    const room = {
      id: 'room',
      video_name: 'Film',
      video_size: '20',
      uploaded: '20',
      video_type: 'video/mp4',
      playing: true,
      position: 9,
      changed_at: new Date(1000),
      video_duration: 10,
      auto_next: false,
    };
    const query = jest
      .fn()
      .mockResolvedValueOnce({ rows: [room] })
      .mockResolvedValueOnce({ rows: [{ now: new Date(2000) }] })
      .mockResolvedValueOnce({ rowCount: 1 });
    const order: string[] = [];
    const transaction = jest.fn(
      async (work: (client: { query: typeof query }) => Promise<unknown>) => {
        const result = await work({ query });
        order.push('commit');
        return result;
      },
    );
    const db = {
      ready: jest.fn().mockResolvedValue(undefined),
      transaction,
    } as unknown as PartyDatabase;
    const notify = jest.fn(() => order.push('notify'));
    const events = { notify } as unknown as PartyEvents;
    const drainObjectDeletes = jest.fn().mockResolvedValue(undefined);
    const assets = { drainObjectDeletes } as unknown as PartyMediaAssets;
    const service = new PartyPlaybackService(db, new PartyAccess(), events, assets, jest.fn());
    await service.advanceFinishedRooms();
    expect(query).toHaveBeenLastCalledWith(expect.stringContaining('video_completed=true'), [
      'room',
      10,
    ]);
    expect(order).toEqual(['commit', 'notify']);
    expect(notify).toHaveBeenCalledWith('room');
    expect(drainObjectDeletes).toHaveBeenCalledTimes(1);
  });
});
