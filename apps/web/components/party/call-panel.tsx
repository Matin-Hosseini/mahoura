'use client';

import { useEffect, useRef, useState } from 'react';
import {
  LuChevronDown,
  LuChevronUp,
  LuMic,
  LuMicOff,
  LuPhone,
  LuPhoneOff,
  LuVideo,
  LuVideoOff,
  LuVolume2,
  LuVolumeX,
} from 'react-icons/lu';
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
}: {
  stream: MediaStream | null;
  name: string;
  camera: boolean;
  mic: boolean;
  local?: boolean;
  muted?: boolean;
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
  // Keep the remote audio element mounted even when the camera is off.
  return (
    <div className={styles.tile}>
      <video
        ref={video}
        autoPlay
        playsInline
        muted={!!local || !!muted}
        aria-label={`${name} call video`}
        className={`${styles.video} ${camera ? '' : styles.hiddenVideo} ${local ? styles.mirror : ''}`}
        onPlaying={() => setBlocked(false)}
      />
      {!camera && (
        <span className={styles.avatar} aria-hidden="true">
          {name.trim().slice(0, 1).toUpperCase() || '♡'}
        </span>
      )}
      <div className={styles.tileLabel}>
        <span>
          {name}
          {local ? ' (you)' : ''}
        </span>
        {mic ? <LuMic aria-label="Microphone on" /> : <LuMicOff aria-label="Microphone off" />}
      </div>
      {!local && stream && blocked && (
        <button
          type="button"
          className={styles.enableAudio}
          onClick={() => {
            void video.current
              ?.play()
              .then(() => setBlocked(false))
              .catch(() => setBlocked(true));
          }}
        >
          Enable call audio
        </button>
      )}
    </div>
  );
}

const statusText = {
  idle: 'Talk while you watch',
  waiting: 'Waiting for your partner',
  connecting: 'Connecting call…',
  connected: 'Call connected',
  reconnecting: 'Reconnecting call…',
};

export function CallPanel({ path, host, name, partner, partnerJoined, connected }: Props) {
  const client = useRef<CallClient | null>(null);
  const [view, setView] = useState<CallView>(emptyCall);
  const [collapsed, setCollapsed] = useState(false);
  const [muted, setMuted] = useState(false);
  const active = view.status !== 'idle';
  useEffect(() => {
    const leave = () => {
      client.current?.stop();
      client.current = null;
    };
    window.addEventListener('pagehide', leave);
    return () => {
      window.removeEventListener('pagehide', leave);
      client.current?.stop('', false);
      client.current = null;
    };
  }, []);
  function join() {
    if (
      !window.isSecureContext ||
      !navigator.mediaDevices?.getUserMedia ||
      !window.RTCPeerConnection
    ) {
      setView({
        ...emptyCall,
        error: 'Calls require HTTPS or localhost and a browser with WebRTC support.',
      });
      return;
    }
    client.current?.stop('', false);
    const call = new CallClient(`${path}/call`, host, setView);
    client.current = call;
    setCollapsed(false);
    setMuted(false);
    call.start();
  }
  function leave() {
    client.current?.stop();
    client.current = null;
  }
  return (
    <section className={styles.panel} aria-label="Private call">
      <header className={styles.header}>
        <div className={styles.heading}>
          <span className={styles.mark}>
            <LuPhone aria-hidden="true" />
          </span>
          <div>
            <h2>Just us, live</h2>
            <p role="status">
              {!active && partnerJoined
                ? `${partner} is waiting in the call`
                : statusText[view.status]}
            </p>
          </div>
        </div>
        {active ? (
          <div className={styles.controls}>
            <button
              type="button"
              aria-label={view.mic ? 'Turn microphone off' : 'Turn microphone on'}
              aria-pressed={view.mic}
              title={view.mic ? 'Turn microphone off' : 'Turn microphone on'}
              disabled={!!view.pending}
              onClick={() => {
                void client.current?.toggle('audio');
              }}
            >
              {view.mic ? <LuMic /> : <LuMicOff />}
            </button>
            <button
              type="button"
              aria-label={view.camera ? 'Turn camera off' : 'Turn camera on'}
              aria-pressed={view.camera}
              title={view.camera ? 'Turn camera off' : 'Turn camera on'}
              disabled={!!view.pending}
              onClick={() => {
                void client.current?.toggle('video');
              }}
            >
              {view.camera ? <LuVideo /> : <LuVideoOff />}
            </button>
            <button
              type="button"
              aria-label={muted ? 'Unmute partner' : 'Mute partner'}
              aria-pressed={muted}
              title={muted ? 'Unmute partner' : 'Mute partner'}
              onClick={() => setMuted((value) => !value)}
            >
              {muted ? <LuVolumeX /> : <LuVolume2 />}
            </button>
            <button
              type="button"
              aria-label={collapsed ? 'Show call video' : 'Hide call video'}
              aria-expanded={!collapsed}
              title={collapsed ? 'Show call video' : 'Hide call video'}
              onClick={() => setCollapsed((value) => !value)}
            >
              {collapsed ? <LuChevronDown /> : <LuChevronUp />}
            </button>
            <button
              type="button"
              className={styles.hangup}
              aria-label="Leave call"
              title="Leave call"
              onClick={leave}
            >
              <LuPhoneOff />
            </button>
          </div>
        ) : (
          <button type="button" className={styles.join} disabled={!connected} onClick={join}>
            <LuPhone aria-hidden="true" /> {partnerJoined ? 'Join call' : 'Start call'}
          </button>
        )}
      </header>
      {active && (
        <>
          <div className={`${styles.tiles} ${collapsed ? styles.collapsed : ''}`}>
            <MediaTile stream={view.local} name={name} camera={view.camera} mic={view.mic} local />
            <MediaTile
              stream={view.remote}
              name={partner}
              camera={view.peerCamera && view.status === 'connected'}
              mic={view.peerMic}
              muted={muted}
            />
          </div>
          {collapsed && (
            <p className={styles.hint}>
              Video hidden on this screen only. Your device settings are unchanged.
            </p>
          )}
          <p className={styles.hint}>
            {view.pending
              ? 'Waiting for device permission…'
              : 'Call audio and film volume are independent. Camera and microphone are optional.'}
          </p>
        </>
      )}
      {view.error && (
        <p role="alert" className={styles.error}>
          {view.error}
        </p>
      )}
    </section>
  );
}
