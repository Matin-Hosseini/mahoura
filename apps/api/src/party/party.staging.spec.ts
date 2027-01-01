import { isEncoderStaging } from './party.staging';

describe('staging cleanup allowlist', () => {
  const id = '550e8400-e29b-41d4-a716-446655440000';
  it('only accepts generated encoder staging names', () => {
    expect(isEncoderStaging(`${id}.2.mp4.${id}.partial`)).toBe(true);
    expect(isEncoderStaging(`hls-${id}-2.partial`)).toBe(true);
    expect(isEncoderStaging('input-ab12CD')).toBe(true);
    for (const name of [
      `${id}.2.video`,
      `${id}.2.mp4`,
      `hls-${id}-2`,
      'input-private',
      '../input-ab12CD',
      '.keep',
    ]) {
      expect(isEncoderStaging(name)).toBe(false);
    }
  });
});
