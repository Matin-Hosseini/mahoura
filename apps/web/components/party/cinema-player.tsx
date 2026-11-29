'use client';

import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
  type ReactNode,
} from 'react';
import {
  LuMaximize,
  LuMinimize,
  LuPause,
  LuPlay,
  LuVolume2,
  LuVolumeX,
  LuRotateCcw,
  LuRotateCw,
  LuRectangleHorizontal,
  LuSkipForward,
  LuSparkles,
} from 'react-icons/lu';
import { clock } from './protocol';
import { startAmbientLighting, useAmbientPreference } from './ambient-light';
import styles from './cinema-player.module.css';

type Props = {
  video: RefObject<HTMLVideoElement | null>;
  src: string;
  title: string;
  host: boolean;
  playing: boolean;
  disabled: boolean;
  blocked: boolean;
  volume: number;
  muted: boolean;
  theater: boolean;
  canNext: boolean;
  onControl: (playing: boolean, at?: number, completed?: boolean) => void;
  onUnlock: () => void;
  onSync: () => void;
  onVolume: (volume: number, muted: boolean) => void;
  onTheater: () => void;
  onNext: () => void;
  onError: (message: string) => void;
  children?: ReactNode;
};

function applyVideoAudioSettings(element: HTMLVideoElement, volume: number, muted: boolean) {
  element.volume = volume;
  element.muted = muted;
}

export function CinemaPlayer({
  video,
  src,
  title,
  host,
  playing,
  disabled,
  blocked,
  volume,
  muted,
  theater,
  canNext,
  onControl,
  onUnlock,
  onSync,
  onVolume,
  onTheater,
  onNext,
  onError,
  children,
}: Props) {
  const frame = useRef<HTMLDivElement>(null);
  const ambientCanvas = useRef<HTMLCanvasElement>(null);
  const [ambient, setAmbient] = useAmbientPreference();
  const hideTimer = useRef<number | null>(null);
  const preview = useRef<number | null>(null);
  const scrubbing = useRef(false);
  const [position, setPosition] = useState(0);
  const [duration, setDuration] = useState(0);
  const [buffered, setBuffered] = useState(0);
  const [seek, setSeek] = useState<number | null>(null);
  const [waiting, setWaiting] = useState(false);
  const [visible, setVisible] = useState(true);
  const [fullscreen, setFullscreen] = useState(false);

  useEffect(() => {
    const update = () => setFullscreen(document.fullscreenElement === frame.current);
    document.addEventListener('fullscreenchange', update);
    return () => document.removeEventListener('fullscreenchange', update);
  }, []);
  useEffect(
    () => () => {
      if (hideTimer.current !== null) window.clearTimeout(hideTimer.current);
    },
    [],
  );

  useEffect(() => {
    const element = video.current;
    const canvas = ambientCanvas.current;
    if (ambient && element && canvas) return startAmbientLighting(element, canvas);
  }, [ambient, src, video]);

  function reveal() {
    setVisible(true);
    if (hideTimer.current !== null) window.clearTimeout(hideTimer.current);
    hideTimer.current = window.setTimeout(() => setVisible(false), 3000);
  }
  function updateTime() {
    const element = video.current;
    if (!element) return;
    setPosition(element.currentTime);
    setDuration(Number.isFinite(element.duration) ? element.duration : 0);
    let end = 0;
    for (let i = 0; i < element.buffered.length; i++) {
      if (
        element.buffered.start(i) <= element.currentTime &&
        element.buffered.end(i) >= element.currentTime
      ) {
        end = element.buffered.end(i);
        break;
      }
    }
    setBuffered(end);
  }
  function toggle() {
    if (!disabled && duration > 0) {
      onControl(!playing, video.current?.ended ? 0 : undefined);
      reveal();
    }
  }
  function jump(delta: number) {
    if (disabled || !duration) return;
    onControl(playing, Math.max(0, Math.min(duration, (video.current?.currentTime ?? 0) + delta)));
    reveal();
  }
  function finishSeek(commit = true) {
    const value = preview.current;
    preview.current = null;
    scrubbing.current = false;
    setSeek(null);
    if (commit && value !== null && !disabled) onControl(playing, value);
  }
  async function toggleFullscreen() {
    try {
      if (document.fullscreenElement === frame.current) await document.exitFullscreen();
      else if (frame.current?.requestFullscreen) await frame.current.requestFullscreen();
      else onError('Fullscreen is unavailable on this device. Try theater mode.');
    } catch {
      onError('Fullscreen is unavailable on this device. Try theater mode.');
    }
  }
  function keyboard(event: KeyboardEvent<HTMLDivElement>) {
    if (event.target !== event.currentTarget && !(event.target instanceof HTMLVideoElement)) return;
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const key = event.key.toLowerCase();
    if (![' ', 'k', 'arrowleft', 'arrowright', 'm', 'f', 't'].includes(key)) return;
    event.preventDefault();
    if (key === ' ' || key === 'k') toggle();
    else if (key === 'arrowleft') jump(-10);
    else if (key === 'arrowright') jump(10);
    else if (key === 'm') onVolume(volume || 1, !(muted || volume === 0));
    else if (key === 'f') void toggleFullscreen();
    else if (key === 't') onTheater();
    reveal();
  }
  const shown = seek ?? position;
  const percent = (value: number) =>
    duration > 0 ? Math.min(100, Math.max(0, (value / duration) * 100)) : 0;
  const showControls = visible || !playing || waiting || blocked || seek !== null;
  return (
    <div className={styles.stage}>
      {ambient && <canvas ref={ambientCanvas} className={styles.ambient} aria-hidden="true" />}
      <div
        ref={frame}
        className={styles.player}
        role="region"
        aria-label={`Video player: ${title}`}
        tabIndex={0}
        onKeyDown={keyboard}
        onPointerMove={reveal}
        onFocus={reveal}
      >
        <video
          ref={video}
          src={src}
          playsInline
          preload="metadata"
          onLoadedMetadata={() => {
            const element = video.current;
            if (!element) return;

            applyVideoAudioSettings(element, volume, muted);

            updateTime();
            onSync();
          }}
          onDurationChange={updateTime}
          onTimeUpdate={updateTime}
          onProgress={updateTime}
          onWaiting={() => setWaiting(true)}
          onPlaying={() => {
            setWaiting(false);
            reveal();
          }}
          onCanPlay={() => setWaiting(false)}
          onEnded={() => {
            if (host) onControl(false, undefined, true);
          }}
          onError={() => onError('Video cannot be played. Try a compatible H.264/AAC MP4 or WebM.')}
        />
        <button
          type="button"
          className={styles.surface}
          tabIndex={-1}
          aria-label="Toggle playback"
          onClick={() => {
            frame.current?.focus({ preventScroll: true });
            if (showControls) toggle();
            else reveal();
          }}
        />
        {children}
        {waiting && !blocked && (
          <div className={styles.waiting} role="status">
            Buffering…
          </div>
        )}
        {blocked && (
          <button type="button" className={styles.unlock} onClick={onUnlock}>
            Enable playback / sound
          </button>
        )}
        {!playing && !blocked && !waiting && (
          <button
            type="button"
            className={styles.centerPlay}
            aria-label="Start playback"
            disabled={disabled || !duration}
            onClick={toggle}
          >
            <LuPlay aria-hidden="true" />
          </button>
        )}
        <div className={`${styles.overlay} ${showControls ? '' : styles.hidden}`}>
          <div className={styles.timeline}>
            <div className={styles.track} aria-hidden="true">
              <span className={styles.buffered} style={{ width: `${percent(buffered)}%` }} />
              <span className={styles.played} style={{ width: `${percent(shown)}%` }} />
            </div>
            <input
              aria-label="Seek position"
              aria-valuetext={`${clock(shown)} of ${clock(duration)}`}
              type="range"
              min={0}
              max={duration || 1}
              step={0.1}
              value={Math.min(shown, duration || 1)}
              disabled={disabled || !duration}
              onPointerDown={(event) => {
                scrubbing.current = true;
                event.currentTarget.setPointerCapture?.(event.pointerId);
              }}
              onPointerUp={() => finishSeek()}
              onPointerCancel={() => finishSeek(false)}
              onLostPointerCapture={() => finishSeek()}
              onKeyDown={() => {
                scrubbing.current = true;
              }}
              onKeyUp={() => finishSeek()}
              onBlur={() => finishSeek()}
              onChange={(event) => {
                const value = Number(event.target.value);
                preview.current = value;
                setSeek(value);
                if (!scrubbing.current) finishSeek();
              }}
            />
          </div>
          <div className={styles.controls}>
            <button
              type="button"
              aria-label={playing ? 'Pause' : 'Play'}
              title={playing ? 'Pause (K)' : 'Play (K)'}
              disabled={disabled || !duration}
              onClick={toggle}
            >
              {playing ? <LuPause aria-hidden="true" /> : <LuPlay aria-hidden="true" />}
            </button>
            <button
              type="button"
              aria-label="Back 10 seconds"
              title="Back 10 seconds (←)"
              disabled={disabled || !duration}
              onClick={() => jump(-10)}
            >
              <LuRotateCcw aria-hidden="true" />
              <small>10</small>
            </button>
            <button
              type="button"
              aria-label="Forward 10 seconds"
              title="Forward 10 seconds (→)"
              disabled={disabled || !duration}
              onClick={() => jump(10)}
            >
              <LuRotateCw aria-hidden="true" />
              <small>10</small>
            </button>
            <button
              type="button"
              aria-label="Next film"
              title="Next film"
              disabled={!canNext || disabled}
              onClick={onNext}
            >
              <LuSkipForward aria-hidden="true" />
            </button>
            <span className={styles.time}>
              {clock(shown)} <span>/ {clock(duration)}</span>
            </span>
            <div className={styles.spacer} />
            <button
              type="button"
              aria-label={muted || volume === 0 ? 'Unmute' : 'Mute'}
              title="Mute / unmute (M)"
              onClick={() => onVolume(volume || 1, !(muted || volume === 0))}
            >
              {muted || volume === 0 ? (
                <LuVolumeX aria-hidden="true" />
              ) : (
                <LuVolume2 aria-hidden="true" />
              )}
            </button>
            <input
              className={styles.volume}
              aria-label="Volume"
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={muted ? 0 : volume}
              onChange={(event) => onVolume(Number(event.target.value), false)}
            />
            <button
              type="button"
              aria-label="Ambient lighting"
              aria-pressed={ambient}
              title="Ambient lighting"
              onClick={() => setAmbient(!ambient)}
            >
              <LuSparkles aria-hidden="true" />
            </button>
            <button
              type="button"
              aria-label="Theater mode"
              aria-pressed={theater}
              title="Theater mode (T)"
              onClick={onTheater}
            >
              <LuRectangleHorizontal aria-hidden="true" />
            </button>
            <button
              type="button"
              aria-label={fullscreen ? 'Exit fullscreen' : 'Fullscreen'}
              title="Fullscreen (F)"
              onClick={() => {
                void toggleFullscreen();
              }}
            >
              {fullscreen ? <LuMinimize aria-hidden="true" /> : <LuMaximize aria-hidden="true" />}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
