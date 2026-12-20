'use client';

import Hls from 'hls.js';
import { useEffect, useRef, useState, type ComponentProps } from 'react';
import { CinemaPlayer } from './cinema-player';
import { api, type Snapshot } from './protocol';
import styles from './adaptive-cinema-player.module.css';

type Props = ComponentProps<typeof CinemaPlayer> & {
  roomPath: string;
  version: number;
  hlsStatus: NonNullable<Snapshot['video']>['hlsStatus'];
  onPrepared: (snapshot: Snapshot) => void;
};

type Quality = { index: number; label: string };

export function AdaptiveCinemaPlayer({
  roomPath,
  version,
  hlsStatus,
  onPrepared,
  ...player
}: Props) {
  const { video, src, host, connected } = player;
  const [adaptive, setAdaptive] = useState(false);
  const [levels, setLevels] = useState<Quality[]>([]);
  const [level, setLevel] = useState(-1);
  const [requesting, setRequesting] = useState(false);
  const [error, setError] = useState('');
  const engine = useRef<Hls | null>(null);
  const manifest = `${roomPath}/hls/${version}/master.m3u8`;
  const ready = hlsStatus === 'ready';

  useEffect(() => {
    const element = video.current;
    if (!adaptive || !ready || !element) return;
    let active = true;
    const fallback = () => {
      if (!active) return;
      setAdaptive(false);
      setError('Adaptive streaming failed. Playing the original film instead.');
    };
    let hls: Hls | undefined;
    if (Hls.isSupported()) {
      hls = new Hls({ enableWorker: true });
      engine.current = hls;
      hls.on(Hls.Events.MANIFEST_PARSED, (_event, data) => {
        if (!active) return;
        setLevels(
          data.levels.map((item, index) => ({
            index,
            label: item.height
              ? `${item.height}p · ${Math.round(item.bitrate / 1000)} kbps`
              : `${Math.round(item.bitrate / 1000)} kbps`,
          })),
        );
      });
      hls.on(Hls.Events.ERROR, (_event, data) => {
        if (data.fatal) fallback();
      });
      hls.loadSource(manifest);
      hls.attachMedia(element);
    } else {
      element.addEventListener('error', fallback);
      element.setAttribute('src', manifest);
      element.load();
    }
    return () => {
      active = false;
      engine.current = null;
      hls?.destroy();
      element.removeEventListener('error', fallback);
      if (element.isConnected && element.getAttribute('data-film-src') === src) {
        element.setAttribute('src', src);
        element.load();
      }
    };
  }, [adaptive, manifest, ready, src, video]);

  async function prepare() {
    setRequesting(true);
    setError('');
    try {
      onPrepared(await api<Snapshot>(`${roomPath}/hls`, 'POST', { version }));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not prepare adaptive streaming.');
    } finally {
      setRequesting(false);
    }
  }

  function enable() {
    if (!Hls.isSupported() && !video.current?.canPlayType('application/vnd.apple.mpegurl')) {
      setError('This browser does not support HLS. The original film is still available.');
      return;
    }
    setError('');
    setLevel(-1);
    setLevels([]);
    setAdaptive(true);
  }

  function selectQuality(value: number) {
    if (!engine.current) return;
    engine.current.currentLevel = value;
    setLevel(value);
  }

  return (
    <>
      <CinemaPlayer {...player} />
      {hlsStatus !== undefined && (
        <section className={styles.controls} aria-label="Streaming quality">
          <div className={styles.status} aria-live="polite">
            <strong>Streaming quality</strong>
            <span>
              {hlsStatus === 'queued' || hlsStatus === 'processing'
                ? 'Preparing adaptive video… Original playback remains available.'
                : hlsStatus === 'failed'
                  ? 'Adaptive preparation failed. Original playback is available.'
                  : ready
                    ? adaptive
                      ? 'Adaptive streaming'
                      : 'Original quality'
                    : 'Adaptive video has not been prepared.'}
            </span>
          </div>
          <div className={styles.actions}>
            {host && (hlsStatus === 'idle' || hlsStatus === 'failed') && (
              <button
                type="button"
                disabled={!connected || requesting}
                onClick={() => void prepare()}
              >
                {requesting ? 'Requesting…' : 'Prepare adaptive video'}
              </button>
            )}
            {ready &&
              (adaptive ? (
                <>
                  <label>
                    Quality
                    <select
                      value={level}
                      disabled={levels.length === 0}
                      onChange={(event) => selectQuality(Number(event.target.value))}
                    >
                      <option value={-1}>Auto</option>
                      {levels.map((item) => (
                        <option key={item.index} value={item.index}>
                          {item.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <button type="button" onClick={() => setAdaptive(false)}>
                    Original
                  </button>
                </>
              ) : (
                <button type="button" onClick={enable}>
                  Use adaptive video
                </button>
              ))}
          </div>
          {error && <p role="alert">{error}</p>}
        </section>
      )}
    </>
  );
}
