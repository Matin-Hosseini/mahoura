'use client';

import type { Participant } from 'livekit-client';
import {
  defaultParticipantAudio,
  participantQualityLabel,
  type ParticipantAudioPreference,
} from './call-participant-audio';
import styles from './call-participant-controls.module.css';

type ParticipantInfo = Pick<Participant, 'identity' | 'name' | 'isLocal' | 'connectionQuality'>;

type Props = {
  participants: readonly ParticipantInfo[];
  preferences: ReadonlyMap<string, ParticipantAudioPreference>;
  fallbackName: string;
  disabled: boolean;
  reconnecting: boolean;
  error: string;
  onChange: (identity: string, preference: ParticipantAudioPreference) => void;
};

export function CallParticipantControls({
  participants,
  preferences,
  fallbackName,
  disabled,
  reconnecting,
  error,
  onChange,
}: Props) {
  if (participants.length === 0) return null;

  return (
    <details className={styles.panel}>
      <summary>Participant audio and connection</summary>
      <div className={styles.body}>
        <p>These controls change only what you hear in the lounge.</p>
        {reconnecting && <p role="status">Reconnecting. Your audio preferences are retained.</p>}
        <ul className={styles.list}>
          {participants.map((participant) => {
            const name =
              participant.name || (participant.isLocal ? fallbackName : participant.identity);
            const preference = preferences.get(participant.identity) ?? defaultParticipantAudio;
            const quality = reconnecting
              ? 'Reconnecting'
              : participantQualityLabel(participant.connectionQuality);
            return (
              <li key={participant.identity} className={styles.item}>
                <div className={styles.header}>
                  <strong>{participant.isLocal ? `${name} (You)` : name}</strong>
                  <span
                    className={styles.quality}
                    data-quality={reconnecting ? 'unknown' : participant.connectionQuality}
                    title="Media connection quality"
                  >
                    {quality}
                  </span>
                </div>
                {!participant.isLocal && (
                  <div className={styles.controls}>
                    <label className={styles.volume}>
                      <span>
                        Volume <strong>{preference.volume}%</strong>
                      </span>
                      <input
                        type="range"
                        min={0}
                        max={100}
                        step={1}
                        value={preference.volume}
                        aria-label={`Volume for ${name}`}
                        disabled={disabled}
                        onChange={(event) =>
                          onChange(participant.identity, {
                            ...preference,
                            volume: event.target.valueAsNumber,
                          })
                        }
                      />
                    </label>
                    <button
                      type="button"
                      aria-label={`Mute ${name} locally`}
                      aria-pressed={preference.muted}
                      disabled={disabled}
                      onClick={() =>
                        onChange(participant.identity, {
                          ...preference,
                          muted: !preference.muted,
                        })
                      }
                    >
                      {preference.muted ? 'Muted' : 'Mute'}
                    </button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
        {error && (
          <p role="alert" className={styles.error}>
            {error}
          </p>
        )}
      </div>
    </details>
  );
}
