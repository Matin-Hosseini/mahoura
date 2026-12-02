'use client';

import { useEffect, useRef, useState } from 'react';
import {
  LuMic,
  LuMicOff,
  LuMonitorUp,
  LuVideo,
  LuVideoOff,
  LuVolume2,
  LuVolumeX,
  LuUsers,
} from 'react-icons/lu';
import { RippleButton } from '../ui/ripple-button';
import { CallClient, emptyCall, type CallView } from './call-client';
import styles from './call-panel.module.css';

type Props = {
  path: string;
  host: boolean;
  name: string;
  partner: string;
  partnerJoined: boolean;
  connected: boolean;
};

function MediaTile({
  stream,
  name,
  camera,
  mic,
  local,
  muted,
  status,
}: {
  stream: MediaStream | null;
  name: string;
  camera: boolean;
  mic: boolean;
  local?: boolean;
  muted?: boolean;
  status: string;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const [blocked, setBlocked] = useState(false);
  useEffect(() => {
    const element = video.current;
    if (!element) return;
    element.srcObject = stream;
    let active = true;
    if (stream)
      void element
        .play()
        .then(() => {
          if (active) setBlocked(false);
        })
        .catch(() => {
          if (active) setBlocked(true);
        });
    return () => {
      active = false;
      element.srcObject = null;
    };
  }, [stream]);
  const initial = name.trim().slice(0, 1).toUpperCase() || '♡';
  return (
    <article className={styles.tile} aria-label={`${name} media state`}>
      <video
        ref={video}
        autoPlay
        playsInline
        muted={!!local || !!muted}
        aria-label={`${name} video`}
        className={`${styles.video} ${camera ? '' : styles.hiddenVideo} ${local ? styles.mirror : ''}`}
        onPlaying={() => setBlocked(false)}
      />
      {!camera && (
        <span className={styles.avatar} aria-hidden="true">
          {initial}
        </span>
      )}
      <div className={styles.tileGlow} aria-hidden="true" />
      <div className={styles.tileLabel}>
        <div>
          <strong>{local ? `${name} (You)` : name}</strong>
          <small>{status}</small>
        </div>
        <span className={styles.indicators}>
          {mic ? <LuMic aria-label="Microphone on" /> : <LuMicOff aria-label="Microphone off" />}
          {camera ? <LuVideo aria-label="Camera on" /> : <LuVideoOff aria-label="Camera off" />}
        </span>
      </div>
      {blocked && !local && (
        <span className={styles.audioHint} role="status">
          Tap once if your browser blocks remote playback.
        </span>
      )}
    </article>
  );
}

export function CallPanel({ path, host, name, partner, partnerJoined, connected }: Props) {
  const client = useRef<CallClient | null>(null);
  const started = useRef(false);
  const [view, setView] = useState<CallView>(emptyCall);
  const [muted, setMuted] = useState(false);

  useEffect(() => {
    if (!connected) {
      client.current?.stop('', false);
      client.current = null;
      started.current = false;
      return;
    }
    if (started.current) return;
    const call = new CallClient(`${path}/call`, host, setView);
    client.current = call;
    started.current = true;
    call.start();
    return () => {
      call.stop('', false);
      if (client.current === call) client.current = null;
      started.current = false;
    };
  }, [connected, host, path]);

  // Keep the rendered state in sync with room connectivity without setting
  // React state from inside an effect. The client is stopped silently on disconnect.
  const activeView = connected ? view : emptyCall;
  const participantCount = 1 + Number(partnerJoined);
  const partnerStatus = !partnerJoined
    ? 'Not in the room yet'
    : activeView.status === 'connected'
      ? 'Ready to talk'
      : activeView.status === 'connecting' || activeView.status === 'reconnecting'
        ? 'Joining voice & video'
        : 'In the room';
  const roomStatus =
    !connected || activeView.error
      ? 'Reconnecting room…'
      : partnerJoined
        ? 'Voice and camera are always ready here.'
        : 'When your guest arrives, both of you can unmute or open camera instantly.';

  return (
    <section className={styles.panel} aria-label="Shared voice and camera lounge">
      <header className={styles.header}>
        <div className={styles.heading}>
          <span className={styles.mark} aria-hidden="true">
            <LuMonitorUp />
          </span>
          <div>
            <span className={styles.kicker}>LIVE LOUNGE</span>
            <h2>Talk while the movie plays</h2>
            <p>{roomStatus}</p>
          </div>
        </div>
        <div className={styles.presence} role="status" aria-live="polite">
          <LuUsers aria-hidden="true" />
          {participantCount}/2 here
        </div>
      </header>

      <div className={styles.tiles}>
        <MediaTile
          stream={activeView.local}
          name={name}
          camera={activeView.camera}
          mic={activeView.mic}
          local
          status={activeView.camera || activeView.mic ? 'On air' : 'Quiet mode'}
        />
        <MediaTile
          stream={activeView.remote}
          name={partner}
          camera={activeView.peerCamera && activeView.status === 'connected'}
          mic={activeView.peerMic}
          muted={muted}
          status={partnerStatus}
        />
      </div>

      <div className={styles.quickStats}>
        <span className={styles.statChip}>{activeView.mic ? 'Mic on' : 'Mic off'}</span>
        <span className={styles.statChip}>{activeView.camera ? 'Camera on' : 'Camera off'}</span>
        <span className={styles.statChip}>
          {activeView.status === 'connected'
            ? 'Connected'
            : partnerJoined
              ? 'Listening for your guest'
              : 'Waiting for guest'}
        </span>
      </div>

      <div className={styles.toolbar} role="group" aria-label="Voice and video controls">
        <RippleButton
          type="button"
          className={`${styles.controlButton} ${activeView.mic ? styles.active : ''}`}
          rippleColor="rgba(255,255,255,0.45)"
          aria-label={activeView.mic ? 'Turn microphone off' : 'Turn microphone on'}
          aria-pressed={activeView.mic}
          title={activeView.mic ? 'Turn microphone off' : 'Turn microphone on'}
          disabled={!connected || !!activeView.pending}
          onClick={() => {
            void client.current?.toggle('audio');
          }}
        >
          {activeView.mic ? <LuMic /> : <LuMicOff />}
          <span>{activeView.mic ? 'Mic' : 'Unmute'}</span>
        </RippleButton>
        <RippleButton
          type="button"
          className={`${styles.controlButton} ${activeView.camera ? styles.active : ''}`}
          rippleColor="rgba(255,255,255,0.45)"
          aria-label={activeView.camera ? 'Turn camera off' : 'Turn camera on'}
          aria-pressed={activeView.camera}
          title={activeView.camera ? 'Turn camera off' : 'Turn camera on'}
          disabled={!connected || !!activeView.pending}
          onClick={() => {
            void client.current?.toggle('video');
          }}
        >
          {activeView.camera ? <LuVideo /> : <LuVideoOff />}
          <span>{activeView.camera ? 'Camera' : 'Start cam'}</span>
        </RippleButton>
        <RippleButton
          type="button"
          className={`${styles.controlButton} ${muted ? styles.warning : ''}`}
          rippleColor="rgba(255,255,255,0.4)"
          aria-label={muted ? 'Unmute partner' : 'Mute partner'}
          aria-pressed={muted}
          title={muted ? 'Unmute partner' : 'Mute partner'}
          onClick={() => setMuted((value) => !value)}
        >
          {muted ? <LuVolumeX /> : <LuVolume2 />}
          <span>{muted ? 'Partner muted' : 'Partner audio'}</span>
        </RippleButton>
      </div>

      <p className={styles.hint}>
        There is no separate call step anymore. As soon as both of you are in the room, you can turn
        your microphone or camera on whenever you want.
      </p>
      {activeView.error && (
        <p role="alert" className={styles.error}>
          {activeView.error}
        </p>
      )}
    </section>
  );
}
