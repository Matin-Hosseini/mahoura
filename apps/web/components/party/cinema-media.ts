export type VideoFit = 'contain' | 'cover';
export type CaptionBackground = 'soft' | 'solid' | 'clear';

export type NativeAudioTrack = {
  readonly label: string;
  readonly language: string;
  enabled: boolean;
};

export type NativeAudioTrackList = {
  readonly length: number;
  readonly [index: number]: NativeAudioTrack | undefined;
  addEventListener?: EventTarget['addEventListener'];
  removeEventListener?: EventTarget['removeEventListener'];
};

export type NativeAudioOption = { index: number; label: string; enabled: boolean };

export function nativeAudioTracks(video: HTMLVideoElement) {
  return (video as HTMLVideoElement & { audioTracks?: NativeAudioTrackList }).audioTracks;
}

export function observeNativeAudioTracks(
  tracks: NativeAudioTrackList | undefined,
  refresh: () => void,
) {
  if (
    !tracks ||
    typeof tracks.addEventListener !== 'function' ||
    typeof tracks.removeEventListener !== 'function'
  )
    return () => undefined;
  const events = ['addtrack', 'removetrack', 'change'] as const;
  for (const event of events) tracks.addEventListener(event, refresh);
  return () => {
    for (const event of events) tracks.removeEventListener?.(event, refresh);
  };
}

export function audioTrackOptions(tracks: NativeAudioTrackList | undefined) {
  const options: NativeAudioOption[] = [];
  if (!tracks) return options;
  for (let index = 0; index < tracks.length; index++) {
    const track = tracks[index];
    if (!track) continue;
    const label = track.label.trim() || track.language.trim() || `Track ${index + 1}`;
    options.push({ index, label, enabled: track.enabled });
  }
  return options;
}

export function selectAudioTrack(tracks: NativeAudioTrackList | undefined, index: number) {
  if (!tracks || !Number.isInteger(index) || index < 0 || index >= tracks.length) return false;
  const target = tracks[index];
  if (!target) return false;
  // Enable the chosen track before disabling other tracks; preserve the movie's volume.
  target.enabled = true;
  for (let cursor = 0; cursor < tracks.length; cursor++) {
    const track = tracks[cursor];
    if (track && cursor !== index) track.enabled = false;
  }
  return true;
}

export function canPictureInPicture(element: HTMLVideoElement) {
  return (
    document.pictureInPictureEnabled === true &&
    typeof element.requestPictureInPicture === 'function' &&
    typeof document.exitPictureInPicture === 'function'
  );
}

export function volumeStep(volume: number, direction: -1 | 1) {
  return Math.max(0, Math.min(1, Math.round((volume + direction * 0.05) * 100) / 100));
}

const bookmarkPrefix = 'mahoura:cinema-bookmark:';

export function readBookmark(src: string) {
  try {
    const raw = sessionStorage.getItem(bookmarkPrefix + src);
    if (raw === null) return null;
    const value = Number(raw);
    return Number.isFinite(value) && value >= 0 ? value : null;
  } catch {
    return null;
  }
}

export function saveBookmark(src: string, position: number) {
  if (!Number.isFinite(position) || position < 0) return false;
  try {
    sessionStorage.setItem(bookmarkPrefix + src, String(position));
    return true;
  } catch {
    return false;
  }
}
