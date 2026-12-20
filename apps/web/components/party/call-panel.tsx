'use client';

import { useEffect, useRef, useState } from 'react';
import {
  LuMic,
  LuMicOff,
  LuMonitorUp,
  LuPhoneOff,
  LuVideo,
  LuVideoOff,
  LuUsers,
  LuVolume2,
} from 'react-icons/lu';
import { Track, type Participant, type TrackPublication } from 'livekit-client';
import { RippleButton } from '../ui/ripple-button';
import { CallClient, emptyCall, type CallKind, type CallView } from './call-client';
import { CallDeviceSettings } from './call-device-settings';
import { CallParticipantControls } from './call-participant-controls';
import type { MediaPermissions } from './protocol';
import styles from './call-panel.module.css';

type Props = {
  path: string;
  name: string;
  connected: boolean;
  maxParticipants: number;
  mediaPermissions?: MediaPermissions;
};

function publication(
  participant: Participant,
  source: Track.Source,
  kind: Track.Kind,
): TrackPublication | undefined {
  return [...participant.trackPublications.values()].find(
    (item) => item.source === source && item.kind === kind,
  );
}

function VideoSurface({
  track,
  muted,
  mirror = false,
  label,
}: {
  track: TrackPublication['track'];
  muted: boolean;
  mirror?: boolean;
  label: string;
}) {
  const video = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const element = video.current;
    if (!track || !element) return;
    track.attach(element);
    return () => {
      track.detach(element);
    };
  }, [track]);

  return (
    <video
      ref={video}
      autoPlay
      playsInline
      muted={muted}
      aria-label={label}
      className={`${styles.video} ${mirror ? styles.mirror : ''}`}
    />
  );
}

function AudioSurface({ track }: { track: TrackPublication['track'] }) {
  const audio = useRef<HTMLAudioElement>(null);
  useEffect(() => {
    const element = audio.current;
    if (!track || !element) return;
    track.attach(element);
    return () => {
      track.detach(element);
    };
  }, [track]);
  return <audio ref={audio} autoPlay />;
}

function ParticipantTile({
  participant,
  fallbackName,
}: {
  participant: Participant;
  fallbackName: string;
}) {
  const camera = publication(participant, Track.Source.Camera, Track.Kind.Video);
  const audio = publication(participant, Track.Source.Microphone, Track.Kind.Audio);
  const cameraOn = participant.isCameraEnabled && !!camera?.track;
  const micOn = participant.isMicrophoneEnabled;
  const displayName =
    participant.name || (participant.isLocal ? fallbackName : participant.identity);
  const initial = displayName.trim().slice(0, 1).toUpperCase() || 'M';

  return (
    <article
      className={`${styles.tile} ${participant.isSpeaking ? styles.speaking : ''}`}
      aria-label={`${displayName} media state`}
    >
      {cameraOn && camera?.track ? (
        <VideoSurface
          track={camera.track}
          muted={participant.isLocal}
          mirror={participant.isLocal}
          label={`${displayName} camera`}
        />
      ) : (
        <span className={styles.avatar} aria-hidden="true">
          {initial}
        </span>
      )}
      {!participant.isLocal && audio?.track && <AudioSurface track={audio.track} />}
      <div className={styles.tileLabel}>
        <div>
          <strong>{participant.isLocal ? `${displayName} (You)` : displayName}</strong>
          <small>
            {participant.isSpeaking
              ? 'Speaking'
              : participant.isLocal
                ? 'You are here'
                : 'In lounge'}
          </small>
        </div>
        <span className={styles.indicators}>
          {micOn ? <LuMic aria-label="Microphone on" /> : <LuMicOff aria-label="Microphone off" />}
          {cameraOn ? <LuVideo aria-label="Camera on" /> : <LuVideoOff aria-label="Camera off" />}
        </span>
      </div>
    </article>
  );
}

function ScreenShareTile({ participant }: { participant: Participant }) {
  const screen = publication(participant, Track.Source.ScreenShare, Track.Kind.Video);
  if (!screen?.track) return null;
  const displayName = participant.name || participant.identity;
  return (
    <article className={`${styles.tile} ${styles.screenTile}`}>
      <VideoSurface track={screen.track} muted label={`${displayName} screen share`} />
      <div className={styles.tileLabel}>
        <div>
          <strong>{displayName}</strong>
          <small>Screen sharing</small>
        </div>
        <LuMonitorUp aria-label="Screen sharing" />
      </div>
    </article>
  );
}

export function CallPanel({ path, name, connected, maxParticipants, mediaPermissions }: Props) {
  const client = useRef<CallClient | null>(null);
  const [view, setView] = useState<CallView>(emptyCall);

  useEffect(() => {
    const call = new CallClient(path, setView);
    client.current = call;
    void call.start();
    return () => {
      call.stop();
      if (client.current === call) client.current = null;
    };
  }, [path]);

  const canControl = view.status === 'connected' && !view.pending && !view.devices.pending;
  const remoteParticipants = view.participants.filter((participant) => !participant.isLocal);
  const hasRemoteAudio = remoteParticipants.some(
    (participant) => !!publication(participant, Track.Source.Microphone, Track.Kind.Audio)?.track,
  );
  const roomStatus =
    view.status === 'connecting'
      ? 'Connecting securely to the media server…'
      : view.status === 'reconnecting'
        ? 'Restoring your media connection…'
        : view.status === 'error'
          ? 'The media connection needs attention.'
          : view.status === 'connected'
            ? connected
              ? 'Your audio and video are relayed through the room media server.'
              : 'Your Watch Party connection is reconnecting; media remains independent.'
            : 'You are not connected to the media lounge.';

  const toggle = (kind: CallKind) => {
    void client.current?.toggle(kind);
  };

  return (
    <section className={styles.panel} aria-label="Live lounge">
      <header className={styles.header}>
        <div className={styles.heading}>
          <span className={styles.mark} aria-hidden="true">
            <LuMonitorUp />
          </span>
          <div>
            <span className={styles.kicker}>LIVE LOUNGE · SFU</span>
            <h2>Talk while the movie plays</h2>
            <p>{roomStatus}</p>
          </div>
        </div>
        <div className={styles.presence} role="status" aria-live="polite">
          <LuUsers aria-hidden="true" />
          {view.participants.length}/{maxParticipants} live
        </div>
      </header>

      {view.participants.length > 0 ? (
        <div className={styles.tiles}>
          {view.participants.map((participant) => (
            <ParticipantTile
              key={participant.identity}
              participant={participant}
              fallbackName={name}
            />
          ))}
          {view.participants.map((participant) => (
            <ScreenShareTile key={`${participant.identity}:screen`} participant={participant} />
          ))}
        </div>
      ) : (
        <div className={styles.empty}>
          <LuUsers aria-hidden="true" />
          <span>
            {view.status === 'connected'
              ? 'You are connected. Turn on your microphone or camera when you are ready.'
              : 'Joining the shared media room…'}
          </span>
        </div>
      )}

      {mediaPermissions && Object.values(mediaPermissions).some((allowed) => !allowed) && (
        <p className={styles.error} role="status">
          A room manager has restricted one or more of your publishing devices.
        </p>
      )}

      <div className={styles.toolbar} role="group" aria-label="Voice and video controls">
        <RippleButton
          type="button"
          className={`${styles.controlButton} ${view.mic ? styles.active : ''}`}
          rippleColor="rgba(255,255,255,0.45)"
          aria-label={view.mic ? 'Turn microphone off' : 'Turn microphone on'}
          aria-pressed={view.mic}
          disabled={!canControl || (mediaPermissions?.microphone === false && !view.mic)}
          title={mediaPermissions?.microphone === false ? 'Blocked by a room manager' : undefined}
          onClick={() => toggle('audio')}
        >
          {view.mic ? <LuMic /> : <LuMicOff />}
          <span>{view.mic ? 'Mic on' : 'Unmute'}</span>
        </RippleButton>
        <RippleButton
          type="button"
          className={`${styles.controlButton} ${view.camera ? styles.active : ''}`}
          rippleColor="rgba(255,255,255,0.45)"
          aria-label={view.camera ? 'Turn camera off' : 'Turn camera on'}
          aria-pressed={view.camera}
          disabled={!canControl || (mediaPermissions?.camera === false && !view.camera)}
          title={mediaPermissions?.camera === false ? 'Blocked by a room manager' : undefined}
          onClick={() => toggle('video')}
        >
          {view.camera ? <LuVideo /> : <LuVideoOff />}
          <span>{view.camera ? 'Camera on' : 'Start cam'}</span>
        </RippleButton>
        <RippleButton
          type="button"
          className={`${styles.controlButton} ${view.screen ? styles.active : ''}`}
          rippleColor="rgba(255,255,255,0.45)"
          aria-label={view.screen ? 'Stop screen sharing' : 'Share screen'}
          aria-pressed={view.screen}
          disabled={!canControl || (mediaPermissions?.screenShare === false && !view.screen)}
          title={mediaPermissions?.screenShare === false ? 'Blocked by a room manager' : undefined}
          onClick={() => toggle('screen')}
        >
          <LuMonitorUp />
          <span>{view.screen ? 'Stop share' : 'Share screen'}</span>
        </RippleButton>
        <RippleButton
          type="button"
          className={`${styles.controlButton} ${styles.leaveButton}`}
          rippleColor="rgba(255,255,255,0.4)"
          aria-label="Leave voice and video"
          disabled={view.status === 'idle'}
          onClick={() => {
            client.current?.stop();
            setView(emptyCall);
          }}
        >
          <LuPhoneOff />
          <span>Leave call</span>
        </RippleButton>
      </div>

      {(view.status === 'connected' || view.status === 'reconnecting') && (
        <CallDeviceSettings
          devices={view.devices}
          disabled={!canControl}
          onSelect={(kind, id) => void client.current?.selectDevice(kind, id)}
          onRefresh={() => void client.current?.refreshDevices()}
        />
      )}

      {(view.status === 'connected' || view.status === 'reconnecting') && (
        <CallParticipantControls
          participants={view.participants}
          preferences={view.participantAudio}
          fallbackName={name}
          disabled={view.status !== 'connected'}
          reconnecting={view.status === 'reconnecting'}
          error={view.participantAudioError}
          onChange={(identity, preference) =>
            client.current?.setParticipantAudio(identity, preference)
          }
        />
      )}

      {view.audioPlaybackBlocked && hasRemoteAudio && (
        <button
          type="button"
          className={styles.audioHint}
          onClick={() => void client.current?.enableAudio()}
        >
          <LuVolume2 aria-hidden="true" /> Enable participant audio
        </button>
      )}

      {(view.status === 'error' || view.status === 'idle') && (
        <button
          type="button"
          className={styles.retry}
          onClick={() => {
            void client.current?.start();
          }}
        >
          {view.status === 'error' ? 'Reconnect to the lounge' : 'Join voice and video'}
        </button>
      )}

      {view.error && (
        <p role="alert" className={styles.error}>
          {view.error}
        </p>
      )}
    </section>
  );
}
