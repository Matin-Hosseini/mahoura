'use client';

import { useEffect, useRef } from 'react';
import { LuX } from 'react-icons/lu';
import { clock } from './protocol';
import { maxSubtitleTracks, type LocalSubtitleTrack } from './subtitles';
import type { CaptionBackground, NativeAudioOption, VideoFit } from './cinema-media';
import styles from './cinema-player.module.css';

export type SubtitleSize = 'small' | 'normal' | 'large';
export const skipOptions = [5, 10, 15, 30] as const;
export type SkipSeconds = (typeof skipOptions)[number];

type Props = {
  id: string;
  name: string | undefined;
  subtitleTracks: readonly Pick<LocalSubtitleTrack, 'id' | 'name'>[];
  selectedSubtitle: number | null;
  enabled: boolean;
  delay: number;
  size: SubtitleSize;
  skip: SkipSeconds;
  videoFit: VideoFit;
  captionBackground: CaptionBackground;
  audioOptions: readonly NativeAudioOption[];
  audioError: string;
  bookmark: number | null;
  bookmarkError: string;
  canBookmark: boolean;
  canSeekBookmark: boolean;
  onVideoFit: (fit: VideoFit) => void;
  onCaptionBackground: (background: CaptionBackground) => void;
  onAudioTrack: (index: number) => void;
  onSaveBookmark: () => void;
  onSeekBookmark: () => void;
  onSelectSubtitle: (id: number) => void;
  loading: boolean;
  error: string;
  onClose: () => void;
  onFile: (file: File) => void;
  onRemove: () => void;
  onEnabled: (enabled: boolean) => void;
  onDelay: (delay: number) => void;
  onSize: (size: SubtitleSize) => void;
  onSkip: (skip: SkipSeconds) => void;
};

export function PlayerSettings({
  id,
  name,
  subtitleTracks,
  selectedSubtitle,
  enabled,
  delay,
  size,
  skip,
  videoFit,
  captionBackground,
  audioOptions,
  audioError,
  bookmark,
  bookmarkError,
  canBookmark,
  canSeekBookmark,
  onVideoFit,
  onCaptionBackground,
  onAudioTrack,
  onSaveBookmark,
  onSeekBookmark,
  onSelectSubtitle,
  loading,
  error,
  onClose,
  onFile,
  onRemove,
  onEnabled,
  onDelay,
  onSize,
  onSkip,
}: Props) {
  const close = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    close.current?.focus();
  }, []);
  return (
    <section id={id} className={styles.settingsPanel} aria-label="Player settings">
      <header className={styles.settingsHeader}>
        <strong>Player settings</strong>
        <button ref={close} type="button" aria-label="Close player settings" onClick={onClose}>
          <LuX aria-hidden="true" />
        </button>
      </header>
      <div className={styles.settingsBody}>
        <p>Display and audio settings are local. Playback controls affect the room.</p>
        <label className={styles.settingsField}>
          Skip interval
          <select
            value={skip}
            onChange={(event) => {
              const value = skipOptions.find((option) => String(option) === event.target.value);
              if (value !== undefined) onSkip(value);
            }}
          >
            {skipOptions.map((option) => (
              <option key={option} value={option}>
                {option} seconds
              </option>
            ))}
          </select>
        </label>
        <label className={styles.settingsField}>
          Video fit
          <select
            value={videoFit}
            onChange={(event) => {
              const value = event.target.value;
              if (value === 'contain' || value === 'cover') onVideoFit(value);
            }}
          >
            <option value="contain">Fit whole picture</option>
            <option value="cover">Fill screen (crop edges)</option>
          </select>
        </label>
        <fieldset className={styles.subtitleSettings}>
          <legend>Movie audio</legend>
          {audioOptions.length > 1 ? (
            <label className={styles.settingsField}>
              Audio track
              <select
                value={audioOptions.find((option) => option.enabled)?.index ?? ''}
                onChange={(event) => onAudioTrack(Number(event.target.value))}
              >
                <option value="" disabled>
                  No track selected
                </option>
                {audioOptions.map((option) => (
                  <option key={option.index} value={option.index}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <p>No alternate audio tracks exposed by this browser.</p>
          )}
          {audioError && (
            <p className={styles.subtitleError} role="alert">
              {audioError}
            </p>
          )}
        </fieldset>
        <fieldset className={styles.subtitleSettings}>
          <legend>Saved position</legend>
          <p>Keep a personal bookmark in this tab. Seeking will move the whole room.</p>
          {bookmark !== null && <p>Saved at {clock(bookmark)}</p>}
          <button type="button" disabled={!canBookmark} onClick={onSaveBookmark}>
            Save current position
          </button>
          <button
            type="button"
            disabled={bookmark === null || !canSeekBookmark}
            onClick={onSeekBookmark}
          >
            Seek room to saved position
          </button>
          {bookmarkError && (
            <p className={styles.subtitleError} role="alert">
              {bookmarkError}
            </p>
          )}
        </fieldset>
        <fieldset className={styles.subtitleSettings}>
          <legend>Subtitles</legend>
          <label className={styles.settingsField}>
            Choose subtitle file (.srt, .vtt)
            <input
              type="file"
              accept=".srt,.vtt,text/vtt,application/x-subrip"
              disabled={loading || subtitleTracks.length >= maxSubtitleTracks}
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                if (file) onFile(file);
                event.currentTarget.value = '';
              }}
            />
          </label>
          <p>Local only · UTF-8 recommended · 2 MiB per file · Up to {maxSubtitleTracks} tracks</p>
          <p>
            {subtitleTracks.length}/{maxSubtitleTracks} subtitle tracks loaded
          </p>
          {loading && <p role="status">Reading subtitles…</p>}
          {error && (
            <p className={styles.subtitleError} role="alert">
              {error}
            </p>
          )}
          {name && (
            <>
              {subtitleTracks.length > 1 && (
                <label className={styles.settingsField}>
                  Subtitle track
                  <select
                    value={selectedSubtitle ?? ''}
                    onChange={(event) => onSelectSubtitle(Number(event.target.value))}
                  >
                    {subtitleTracks.map((track) => (
                      <option key={track.id} value={track.id}>
                        {track.name}
                        {subtitleTracks.filter((item) => item.name === track.name).length > 1
                          ? ` (#${track.id})`
                          : ''}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <div className={styles.settingsFile}>
                {subtitleTracks.length === 1 && <span dir="auto">{name}</span>}
                <button type="button" disabled={loading} onClick={onRemove}>
                  Remove
                </button>
              </div>
              <label className={styles.settingsCheck}>
                <input
                  type="checkbox"
                  checked={enabled}
                  onChange={(event) => onEnabled(event.target.checked)}
                />{' '}
                Show subtitles
              </label>
              <div className={styles.settingsField}>
                <span>
                  Subtitle delay: {delay > 0 ? '+' : ''}
                  {delay.toFixed(1)} s
                </span>
                <div className={styles.delayControls}>
                  <button
                    type="button"
                    aria-label="Show subtitles earlier"
                    disabled={delay <= -30}
                    onClick={() => onDelay(Math.max(-30, delay - 0.5))}
                  >
                    −0.5 s
                  </button>
                  <button type="button" onClick={() => onDelay(0)}>
                    Reset
                  </button>
                  <button
                    type="button"
                    aria-label="Show subtitles later"
                    disabled={delay >= 30}
                    onClick={() => onDelay(Math.min(30, delay + 0.5))}
                  >
                    +0.5 s
                  </button>
                </div>
                <label className={styles.settingsField}>
                  Fine delay (seconds)
                  <input
                    className={styles.delayInput}
                    type="number"
                    min={-30}
                    max={30}
                    step={0.1}
                    value={delay}
                    onChange={(event) => {
                      if (Number.isFinite(event.target.valueAsNumber))
                        onDelay(event.target.valueAsNumber);
                    }}
                  />
                </label>
              </div>
              <label className={styles.settingsField}>
                Subtitle size
                <select
                  value={size}
                  onChange={(event) => {
                    const value = event.target.value;
                    if (value === 'small' || value === 'normal' || value === 'large') onSize(value);
                  }}
                >
                  <option value="small">Small</option>
                  <option value="normal">Normal</option>
                  <option value="large">Large</option>
                </select>
              </label>
              <label className={styles.settingsField}>
                Subtitle background
                <select
                  value={captionBackground}
                  onChange={(event) => {
                    const value = event.target.value;
                    if (value === 'soft' || value === 'solid' || value === 'clear')
                      onCaptionBackground(value);
                  }}
                >
                  <option value="soft">Translucent</option>
                  <option value="solid">Solid black</option>
                  <option value="clear">Text shadow</option>
                </select>
              </label>
            </>
          )}
        </fieldset>
        <p>Native Picture-in-Picture may not show custom subtitles or room overlays.</p>
        <p>
          Shortcuts: K / Space · Play/pause, J / L or ← / → · Skip, ↑ / ↓ · Volume, 0–9 · Seek room,
          C · Subtitles, M · Mute, F · Fullscreen, T · Cinema focus.
        </p>
      </div>
    </section>
  );
}
