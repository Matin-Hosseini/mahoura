import { hlsAsset, hlsMasterPlaylist, supportedHlsDuration } from './party.hls';

describe('adaptive film assets', () => {
  it('only serves known relative manifests and versioned segment names', () => {
    expect(hlsAsset('master.m3u8')).toBe('application/vnd.apple.mpegurl');
    expect(hlsAsset('low.m3u8')).toBe('application/vnd.apple.mpegurl');
    expect(hlsAsset('high-00001.ts')).toBe('video/mp2t');
    for (const name of ['../master.m3u8', 'index.html', 'high-1.ts', 'master.m3u8.tmp']) {
      expect(hlsAsset(name)).toBeUndefined();
    }
  });

  it('publishes different bandwidths with relative playlists', () => {
    expect(hlsMasterPlaylist()).toBe(
      '#EXTM3U\n#EXT-X-VERSION:3\n' +
        '#EXT-X-STREAM-INF:BANDWIDTH=900000\nlow.m3u8\n' +
        '#EXT-X-STREAM-INF:BANDWIDTH=2500000\nhigh.m3u8\n',
    );
  });

  it('rejects unknown or excessively long source durations', () => {
    expect(supportedHlsDuration('7200\n')).toBe(true);
    for (const value of ['N/A', '', '-1', 'Infinity', '7200.1']) {
      expect(supportedHlsDuration(value)).toBe(false);
    }
  });
});
