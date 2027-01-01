'use client';

import {
  useEffect,
  useId,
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
  LuSkipForward,
  LuSparkles,
  LuSettings,
  LuCaptions,
} from 'react-icons/lu';
import { clock } from './protocol';
import { startAmbientLighting, useAmbientPreference } from './ambient-light';
import styles from './cinema-player.module.css';
import { PlayerSettings, type SkipSeconds, type SubtitleSize } from './player-settings';
import {
  activeSubtitles,
  boundedSubtitleDelay,
  maxSubtitleTracks,
  readSubtitles,
  type LocalSubtitleTrack,
} from './subtitles';
import {
  audioTrackOptions,
  canPictureInPicture,
  nativeAudioTracks,
  observeNativeAudioTracks,
  readBookmark,
  saveBookmark,
  selectAudioTrack,
  volumeStep,
  type CaptionBackground,
  type NativeAudioOption,
  type VideoFit,
} from './cinema-media';

type Props = {
  video: RefObject<HTMLVideoElement | null>;
  src: string;
  title: string;
  host: boolean;
  serverCompletes?: boolean;
  playing: boolean;
  disabled: boolean;
  blocked: boolean;
  syncStatus?: string;
  connected?: boolean;
  volume: number;
  muted: boolean;
  canNext: boolean;
  onControl: (playing: boolean, at?: number, completed?: boolean) => void;
  onUnlock: () => void;
  onSync: () => void;
  onVolume: (volume: number, muted: boolean) => void;
  onNext: () => void;
  onError: (message: string) => void;
  children?: ReactNode;
};

const playerShortcuts = new Set([
  ' ',
  'k',
  'j',
  'l',
  'arrowleft',
  'arrowright',
  'arrowup',
  'arrowdown',
  'm',
  'f',
  'c',
]);

function applyVideoAudioSettings(element: HTMLVideoElement, volume: number, muted: boolean) {
  element.volume = volume;
  element.muted = muted;
}

export function CinemaPlayer({
  video,
  src,
  title,
  host,
  serverCompletes = false,
  playing,
  disabled,
  blocked,
  syncStatus,
  connected = true,
  volume,
  muted,
  canNext,
  onControl,
  onUnlock,
  onSync,
  onVolume,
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
  const [networkError, setNetworkError] = useState(false);
  const [visible, setVisible] = useState(true);
  const [fullscreen, setFullscreen] = useState(false);
  const settingsId = useId();
  const settingsButton = useRef<HTMLButtonElement>(null);
  const settingsWasOpen = useRef(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [skip, setSkip] = useState<SkipSeconds>(10);
  const [subtitleSize, setSubtitleSize] = useState<SubtitleSize>('normal');
  const [subtitlesEnabled, setSubtitlesEnabled] = useState(false);
  const [subtitleTracks, setSubtitleTracks] = useState<LocalSubtitleTrack[]>([]);
  const [selectedSubtitle, setSelectedSubtitle] = useState<number | null>(null);
  const subtitleTrack = subtitleTracks.find((track) => track.id === selectedSubtitle);
  const subtitleDelay = subtitleTrack?.delay ?? 0;
  const [captionBackground, setCaptionBackground] = useState<CaptionBackground>('soft');
  const [videoFit, setVideoFit] = useState<VideoFit>('contain');
  const [audioOptions, setAudioOptions] = useState<NativeAudioOption[]>([]);
  const [audioError, setAudioError] = useState('');
  const [pipSupported, setPipSupported] = useState(false);
  const [pipActive, setPipActive] = useState(false);
  const pipPending = useRef(false);
  const [bookmark, setBookmark] = useState<number | null>(null);
  const [bookmarkError, setBookmarkError] = useState('');
  const [remainingTime, setRemainingTime] = useState(false);
  const [subtitleLoading, setSubtitleLoading] = useState(false);
  const [subtitleError, setSubtitleError] = useState('');
  const subtitleRequest = useRef(0);

  useEffect(() => {
    if (!settingsOpen && settingsWasOpen.current) settingsButton.current?.focus();
    settingsWasOpen.current = settingsOpen;
  }, [settingsOpen]);

  async function loadSubtitle(file: File) {
    if (subtitleLoading || subtitleTracks.length >= maxSubtitleTracks) return;
    const request = ++subtitleRequest.current;
    setSubtitleLoading(true);
    setSubtitleError('');
    try {
      const track = await readSubtitles(file);
      if (request !== subtitleRequest.current) return;
      setSubtitleTracks((previous) => [...previous, { ...track, id: request, delay: 0 }]);
      setSelectedSubtitle(request);
      setSubtitlesEnabled(true);
    } catch (error) {
      if (request === subtitleRequest.current)
        setSubtitleError(error instanceof Error ? error.message : 'Could not read subtitles.');
    } finally {
      if (request === subtitleRequest.current) setSubtitleLoading(false);
    }
  }
  function removeSubtitle() {
    if (subtitleLoading) return;
    const remaining = subtitleTracks.filter((track) => track.id !== selectedSubtitle);
    setSubtitleTracks(remaining);
    setSelectedSubtitle(remaining[0]?.id ?? null);
    setSubtitleError('');
    if (!remaining.length) setSubtitlesEnabled(false);
  }
  function setSubtitleDelay(delay: number) {
    setSubtitleTracks((previous) =>
      previous.map((track) =>
        track.id === selectedSubtitle ? { ...track, delay: boundedSubtitleDelay(delay) } : track,
      ),
    );
  }
  function openSettings() {
    setBookmark(readBookmark(src));
    setBookmarkError('');
    setSettingsOpen(true);
  }
  function closeSettings() {
    setSettingsOpen(false);
    reveal();
  }
  function toggleSubtitles() {
    if (subtitleTrack) setSubtitlesEnabled(!subtitlesEnabled);
    else openSettings();
    reveal();
  }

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

  useEffect(() => {
    const element = video.current;
    if (!element) return;
    const refresh = () => setAudioOptions(audioTrackOptions(nativeAudioTracks(element)));
    let detachTracks = observeNativeAudioTracks(nativeAudioTracks(element), refresh);
    const bindTracks = () => {
      detachTracks();
      detachTracks = observeNativeAudioTracks(nativeAudioTracks(element), refresh);
      refresh();
      setPipSupported(canPictureInPicture(element));
    };
    const updatePip = () => setPipActive(document.pictureInPictureElement === element);
    element.addEventListener('loadedmetadata', bindTracks);
    element.addEventListener('emptied', bindTracks);
    element.addEventListener('enterpictureinpicture', updatePip);
    element.addEventListener('leavepictureinpicture', updatePip);
    return () => {
      detachTracks();
      element.removeEventListener('loadedmetadata', bindTracks);
      element.removeEventListener('emptied', bindTracks);
      element.removeEventListener('enterpictureinpicture', updatePip);
      element.removeEventListener('leavepictureinpicture', updatePip);
    };
  }, [src, video]);

  function changeAudioTrack(index: number) {
    const element = video.current;
    if (!element) return;
    setAudioError('');
    try {
      if (!selectAudioTrack(nativeAudioTracks(element), index))
        throw new Error('This audio track is no longer available.');
      setAudioOptions(audioTrackOptions(nativeAudioTracks(element)));
    } catch (error) {
      setAudioOptions(audioTrackOptions(nativeAudioTracks(element)));
      setAudioError(error instanceof Error ? error.message : 'Could not change the audio track.');
    }
  }

  async function togglePictureInPicture() {
    const element = video.current;
    if (!element || pipPending.current || !canPictureInPicture(element)) return;
    pipPending.current = true;
    try {
      if (document.pictureInPictureElement === element) await document.exitPictureInPicture();
      else await element.requestPictureInPicture();
    } catch {
      onError('Picture-in-Picture could not be opened or closed in this browser.');
    } finally {
      pipPending.current = false;
    }
  }

  function rememberPosition() {
    const element = video.current;
    if (!element || !duration) return;
    if (saveBookmark(src, element.currentTime)) {
      setBookmark(element.currentTime);
      setBookmarkError('');
    } else {
      setBookmarkError('The browser could not save this position.');
    }
  }

  function seekToBookmark() {
    if (disabled || !duration || bookmark === null) return;
    onControl(playing, Math.max(0, Math.min(duration, bookmark)));
    closeSettings();
  }

  // The range request can fail independently of the room event stream.
  useEffect(() => {
    const element = video.current;
    if (connected && element?.error && element.error.code === element.error.MEDIA_ERR_NETWORK)
      element.load();
  }, [connected, video]);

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
      else
        onError('Fullscreen is unavailable on this device. Use your browser fullscreen instead.');
    } catch {
      onError('Fullscreen is unavailable on this device. Use your browser fullscreen instead.');
    }
  }
  function keyboard(event: KeyboardEvent<HTMLDivElement>) {
    if (settingsOpen && event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeSettings();
      return;
    }
    if (settingsOpen) return;
    if (event.target !== event.currentTarget && !(event.target instanceof HTMLVideoElement)) return;
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const key = event.key.toLowerCase();
    if (!playerShortcuts.has(key) && !/^[0-9]$/.test(key)) return;
    event.preventDefault();
    if (key === ' ' || key === 'k') toggle();
    else if (key === 'arrowleft' || key === 'j') jump(-skip);
    else if (key === 'arrowright' || key === 'l') jump(skip);
    else if (key === 'arrowup') onVolume(volumeStep(muted ? 0 : volume, 1), false);
    else if (key === 'arrowdown') onVolume(volumeStep(muted ? 0 : volume, -1), false);
    else if (key === 'm') onVolume(volume || 1, !(muted || volume === 0));
    else if (key === 'f') void toggleFullscreen();
    else if (key === 'c') toggleSubtitles();
    else if (!disabled && duration > 0) onControl(playing, (Number(key) / 10) * duration);
    reveal();
  }
  const shown = seek ?? position;
  const percent = (value: number) =>
    duration > 0 ? Math.min(100, Math.max(0, (value / duration) * 100)) : 0;
  const showControls =
    visible || !playing || waiting || !!syncStatus || blocked || seek !== null || settingsOpen;
  const caption =
    subtitlesEnabled && subtitleTrack
      ? activeSubtitles(subtitleTrack.cues, position, subtitleDelay)
      : '';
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
          data-film-src={src}
          data-fit={videoFit}
          playsInline
          preload={playing ? 'auto' : 'metadata'}
          onLoadedMetadata={() => {
            const element = video.current;
            if (!element) return;

            setNetworkError(false);
            setAudioOptions(audioTrackOptions(nativeAudioTracks(element)));
            setPipSupported(canPictureInPicture(element));
            applyVideoAudioSettings(element, volume, muted);

            updateTime();
            onSync();
          }}
          onDurationChange={updateTime}
          onTimeUpdate={updateTime}
          onSeeked={updateTime}
          onProgress={updateTime}
          onWaiting={() => setWaiting(true)}
          onPlaying={() => {
            setWaiting(false);
            reveal();
          }}
          onCanPlay={() => setWaiting(false)}
          onEnded={() => {
            if (host && !serverCompletes) onControl(false, undefined, true);
          }}
          onError={(event) => {
            const error = event.currentTarget.error;
            if (error && error.code === error.MEDIA_ERR_NETWORK) setNetworkError(true);
            else onError('Video cannot be played. Try a compatible H.264/AAC MP4 or WebM.');
          }}
        />
        <button
          type="button"
          className={styles.surface}
          tabIndex={-1}
          aria-label="Toggle playback"
          onClick={() => {
            frame.current?.focus({ preventScroll: true });
            if (settingsOpen) closeSettings();
            else if (showControls) toggle();
            else reveal();
          }}
        />
        {children}
        {networkError && connected && !settingsOpen && (
          <button type="button" className={styles.unlock} onClick={() => video.current?.load()}>
            Retry video
          </button>
        )}
        {(syncStatus || (waiting && playing)) &&
          !blocked &&
          !(networkError && connected) &&
          !settingsOpen && (
            <div className={styles.waiting} role="status">
              {syncStatus || 'Buffering…'}
            </div>
          )}
        {blocked && !networkError && !settingsOpen && (
          <button type="button" className={styles.unlock} onClick={onUnlock}>
            Enable playback / sound
          </button>
        )}
        {!playing && !blocked && !networkError && !syncStatus && !settingsOpen && (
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
        <div className={styles.controlDock}>
          {caption && !settingsOpen && (
            <div
              className={styles.captions}
              data-size={subtitleSize}
              data-background={captionBackground}
            >
              <span dir="auto">{caption}</span>
            </div>
          )}
          <div
            inert={settingsOpen}
            className={`${styles.overlay} ${showControls ? '' : styles.hidden} ${settingsOpen ? styles.settingsActive : ''}`}
          >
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
                aria-label={`Back ${skip} seconds`}
                title={`Back ${skip} seconds (←)`}
                disabled={disabled || !duration}
                onClick={() => jump(-skip)}
              >
                <LuRotateCcw aria-hidden="true" />
                <small>{skip}</small>
              </button>
              <button
                type="button"
                aria-label={`Forward ${skip} seconds`}
                title={`Forward ${skip} seconds (→)`}
                disabled={disabled || !duration}
                onClick={() => jump(skip)}
              >
                <LuRotateCw aria-hidden="true" />
                <small>{skip}</small>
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
              <button
                type="button"
                className={styles.timeDisplay}
                aria-label={remainingTime ? 'Show elapsed time' : 'Show remaining time'}
                title="Toggle elapsed or remaining time"
                onClick={() => setRemainingTime(!remainingTime)}
              >
                <span className={styles.time}>
                  {remainingTime ? `−${clock(Math.max(0, duration - shown))}` : clock(shown)}{' '}
                  <span>/ {clock(duration)}</span>
                </span>
              </button>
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
                aria-label="Subtitles"
                aria-pressed={subtitlesEnabled}
                title="Subtitles (C)"
                onClick={toggleSubtitles}
              >
                <LuCaptions aria-hidden="true" />
              </button>
              <button
                ref={settingsButton}
                type="button"
                aria-label="Player settings"
                aria-expanded={settingsOpen}
                aria-controls={settingsOpen ? settingsId : undefined}
                title="Player settings"
                onClick={openSettings}
              >
                <LuSettings aria-hidden="true" />
              </button>
              <button
                type="button"
                aria-label="Ambient lighting"
                aria-pressed={ambient}
                title="Ambient lighting"
                onClick={() => setAmbient(!ambient)}
              >
                <LuSparkles aria-hidden="true" />
              </button>
              {pipSupported && (
                <button
                  type="button"
                  aria-label={pipActive ? 'Exit Picture-in-Picture' : 'Picture-in-Picture'}
                  aria-pressed={pipActive}
                  title="Picture-in-Picture (native video only)"
                  disabled={!duration}
                  onClick={() => void togglePictureInPicture()}
                >
                  <span className={styles.pipLabel}>PiP</span>
                </button>
              )}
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
        {settingsOpen && (
          <PlayerSettings
            id={settingsId}
            name={subtitleTrack?.name}
            subtitleTracks={subtitleTracks}
            selectedSubtitle={selectedSubtitle}
            onSelectSubtitle={setSelectedSubtitle}
            enabled={subtitlesEnabled}
            delay={subtitleDelay}
            size={subtitleSize}
            skip={skip}
            videoFit={videoFit}
            captionBackground={captionBackground}
            audioOptions={audioOptions}
            audioError={audioError}
            bookmark={bookmark}
            bookmarkError={bookmarkError}
            canBookmark={duration > 0}
            canSeekBookmark={!disabled && duration > 0}
            onVideoFit={setVideoFit}
            onCaptionBackground={setCaptionBackground}
            onAudioTrack={changeAudioTrack}
            onSaveBookmark={rememberPosition}
            onSeekBookmark={seekToBookmark}
            loading={subtitleLoading}
            error={subtitleError}
            onClose={closeSettings}
            onFile={(file) => {
              void loadSubtitle(file);
            }}
            onRemove={removeSubtitle}
            onEnabled={setSubtitlesEnabled}
            onDelay={setSubtitleDelay}
            onSize={setSubtitleSize}
            onSkip={setSkip}
          />
        )}
      </div>
    </div>
  );
}
