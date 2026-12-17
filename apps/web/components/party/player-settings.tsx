'use client';

import { useEffect, useRef } from 'react';
import { LuX } from 'react-icons/lu';
import styles from './cinema-player.module.css';

export type SubtitleSize = 'small' | 'normal' | 'large';
export const skipOptions = [5, 10, 15, 30] as const;
export type SkipSeconds = (typeof skipOptions)[number];

type Props = {
  id: string;
  name: string | undefined;
  enabled: boolean;
  delay: number;
  size: SubtitleSize;
  skip: SkipSeconds;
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
  enabled,
  delay,
  size,
  skip,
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
        <p>Only affects your player. Your partner stays in sync.</p>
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
        <fieldset className={styles.subtitleSettings}>
          <legend>Subtitles</legend>
          <label className={styles.settingsField}>
            Choose subtitle file (.srt, .vtt)
            <input
              type="file"
              accept=".srt,.vtt,text/vtt,application/x-subrip"
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                if (file) onFile(file);
                event.currentTarget.value = '';
              }}
            />
          </label>
          <p>Local only · UTF-8 recommended · 2 MiB maximum</p>
          {loading && <p role="status">Reading subtitles…</p>}
          {error && (
            <p className={styles.subtitleError} role="alert">
              {error}
            </p>
          )}
          {name && (
            <>
              <div className={styles.settingsFile}>
                <span dir="auto">{name}</span>
                <button type="button" onClick={onRemove}>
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
            </>
          )}
        </fieldset>
        <p>
          Shortcuts: K / Space · Play/pause, ← / → · Skip, C · Subtitles, M · Mute, F · Fullscreen,
          T · Cinema focus.
        </p>
      </div>
    </section>
  );
}
