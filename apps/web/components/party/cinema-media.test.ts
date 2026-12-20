import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  audioTrackOptions,
  observeNativeAudioTracks,
  readBookmark,
  saveBookmark,
  selectAudioTrack,
  volumeStep,
  type NativeAudioTrackList,
} from './cinema-media';

const film = '/api/party/rooms/room/video?v=1';

afterEach(() => {
  sessionStorage.removeItem(`mahoura:cinema-bookmark:${film}`);
});

function tracks(): NativeAudioTrackList {
  return [
    { label: 'Original', language: 'en', enabled: true },
    { label: '', language: 'fa', enabled: false },
  ];
}

describe('cinema media helpers', () => {
  it('handles plain audio track lists and cleans up native listeners', () => {
    const refresh = vi.fn();
    const plainList = { length: 0 };
    const stopPlain = observeNativeAudioTracks(plainList, refresh);
    expect(() => stopPlain()).not.toThrow();

    const target = new EventTarget();
    const liveList: NativeAudioTrackList = {
      length: 0,
      addEventListener: target.addEventListener.bind(target),
      removeEventListener: target.removeEventListener.bind(target),
    };
    const stopLive = observeNativeAudioTracks(liveList, refresh);
    target.dispatchEvent(new Event('change'));
    expect(refresh).toHaveBeenCalledOnce();
    stopLive();
    target.dispatchEvent(new Event('change'));
    expect(refresh).toHaveBeenCalledOnce();
  });

  it('lists native audio tracks with understandable labels and selects just one', () => {
    const list = tracks();
    expect(audioTrackOptions(list)).toEqual([
      { index: 0, label: 'Original', enabled: true },
      { index: 1, label: 'fa', enabled: false },
    ]);
    expect(selectAudioTrack(list, 1)).toBe(true);
    expect(list[0]?.enabled).toBe(false);
    expect(list[1]?.enabled).toBe(true);
    expect(selectAudioTrack(list, 4)).toBe(false);
    expect(list[1]?.enabled).toBe(true);
    expect(audioTrackOptions(undefined)).toEqual([]);
  });

  it('bounds local volume and keeps bookmarks scoped to a film version', () => {
    expect(volumeStep(0.99, 1)).toBe(1);
    expect(volumeStep(0.02, -1)).toBe(0);
    expect(volumeStep(0.75, 1)).toBe(0.8);
    expect(readBookmark(film)).toBeNull();
    expect(saveBookmark(film, 42.5)).toBe(true);
    expect(readBookmark(film)).toBe(42.5);
    expect(readBookmark('/api/party/rooms/room/video?v=2')).toBeNull();
    expect(saveBookmark(film, NaN)).toBe(false);
    expect(readBookmark(film)).toBe(42.5);
  });
});
