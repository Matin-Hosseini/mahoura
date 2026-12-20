import { resolve } from 'node:path';
import { mediaRange } from './party.asset-response';
import { mediaObjectKey, PartyObjectStorage } from './party.storage';

describe('party object storage', () => {
  const directory = resolve('party-media');

  it('creates stable keys for originals, converted films and HLS assets', () => {
    expect(mediaObjectKey(directory, resolve(directory, 'film.1.video'))).toBe(
      'media/film.1.video',
    );
    expect(mediaObjectKey(directory, resolve(directory, 'hls-film-1', 'master.m3u8'))).toBe(
      'media/hls-film-1/master.m3u8',
    );
    expect(() => mediaObjectKey(directory, resolve(directory, '..', 'outside.video'))).toThrow();
    expect(() => mediaObjectKey(directory, directory)).toThrow();
  });

  it('keeps host-only local storage available without S3 credentials', async () => {
    const storage = new PartyObjectStorage(directory, {});
    const path = resolve(directory, 'film.video');
    expect(storage.enabled).toBe(false);
    await expect(storage.publish(path, 'video/mp4')).resolves.toBeUndefined();
    await expect(storage.asset(path, 'video/mp4')).resolves.toEqual({ path, type: 'video/mp4' });
    storage.destroy();
  });

  it('rejects incomplete explicitly enabled S3 configuration', () => {
    expect(
      () => new PartyObjectStorage(directory, { PARTY_S3_ENDPOINT: 'http://minio:9000' }),
    ).toThrow('Incomplete party object storage configuration.');
  });
});

describe('object byte ranges', () => {
  it('supports closed, open-ended, suffix and clamped ranges', () => {
    expect(mediaRange('bytes=4-7', 20)).toEqual({ start: 4, end: 7 });
    expect(mediaRange('bytes=4-', 20)).toEqual({ start: 4, end: 19 });
    expect(mediaRange('bytes=-4', 20)).toEqual({ start: 16, end: 19 });
    expect(mediaRange('bytes=18-200', 20)).toEqual({ start: 18, end: 19 });
    expect(mediaRange('bytes=-100', 20)).toEqual({ start: 0, end: 19 });
  });

  it('handles unsatisfiable, absent and unsupported multiple ranges', () => {
    expect(mediaRange('bytes=20-', 20)).toBe('unsatisfiable');
    expect(mediaRange('bytes=10-4', 20)).toBe('unsatisfiable');
    expect(mediaRange('bytes=-0', 20)).toBe('unsatisfiable');
    expect(mediaRange(undefined, 20)).toBeUndefined();
    expect(mediaRange('bytes=0-1,4-5', 20)).toBeUndefined();
    expect(mediaRange('items=0-1', 20)).toBeUndefined();
  });
});
