import type { PartyDatabase } from './party.database';
import type { PartyMediaAssets } from './party.media-assets';
import { PartyMediaWorker } from './party.media-worker';

describe('media worker scheduling boundary', () => {
  it('does not access the database when the inline worker is disabled', async () => {
    const ready = jest.fn();
    const db = { ready } as unknown as PartyDatabase;
    const worker = new PartyMediaWorker(db, {} as PartyMediaAssets, jest.fn(), false);
    await worker.poll();
    await worker.recoverDuration();
    worker.prepareMkv('room');
    worker.prepareHls();
    expect(ready).not.toHaveBeenCalled();
    await worker.destroy();
  });

  it('schedules a persisted MKV and HLS request without a snapshot subscriber', async () => {
    const ready = jest.fn().mockResolvedValue(undefined);
    const query = jest
      .fn()
      .mockResolvedValueOnce({ rows: [{ id: 'room' }] })
      .mockResolvedValueOnce({ rowCount: 1 });
    const readOnlyTransaction = jest.fn(
      (work: (client: { query: typeof query }) => Promise<unknown>) => work({ query }),
    );
    const db = { ready, readOnlyTransaction } as unknown as PartyDatabase;
    const worker = new PartyMediaWorker(db, {} as PartyMediaAssets, jest.fn());
    const mkv = jest.spyOn(worker, 'prepareMkv').mockImplementation(() => undefined);
    const hls = jest.spyOn(worker, 'prepareHls').mockImplementation(() => undefined);
    await worker.poll();
    expect(mkv).toHaveBeenCalledWith('room');
    expect(hls).toHaveBeenCalledTimes(1);
    await worker.destroy();
  });
});
