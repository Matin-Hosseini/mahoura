import { describe, expect, it } from 'vitest';
import { isAllowedPartyProxyPath } from '../../lib/party-proxy-path';

const path = 'rooms/550e8400-e29b-41d4-a716-446655440000/hls';

describe('adaptive video proxy', () => {
  it('only accepts preparation and exact versioned manifests and segments', () => {
    for (const suffix of ['', '/1/master.m3u8', '/1/low.m3u8', '/1/high-00000.ts']) {
      expect(isAllowedPartyProxyPath(path + suffix)).toBe(true);
    }
    for (const suffix of [
      '/master.m3u8',
      '/no-version/master.m3u8',
      '/1/../master.m3u8',
      '/1/masterXm3u8',
      '/1/high-0.ts',
      '/1/high-00000.ts/extra',
    ]) {
      expect(isAllowedPartyProxyPath(path + suffix)).toBe(false);
    }
  });
});
