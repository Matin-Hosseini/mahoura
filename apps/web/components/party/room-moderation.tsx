'use client';

import { useState } from 'react';
import { api, type MediaPermissions, type Snapshot } from './protocol';
import styles from './room-moderation.module.css';

type Props = {
  path: string;
  snapshot: Snapshot;
  connected: boolean;
  onSnapshot: (snapshot: Snapshot) => void;
};

const sources: { source: keyof MediaPermissions; label: string }[] = [
  { source: 'microphone', label: 'Microphone' },
  { source: 'camera', label: 'Camera' },
  { source: 'screenShare', label: 'Screen share' },
];

export function RoomModeration({ path, snapshot, connected, onSnapshot }: Props) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const manager = snapshot.permissions.manageParticipants;
  const locked = snapshot.roomLocked === true;
  const disabled = pending || !connected;

  async function change(endpoint: string, body: Record<string, unknown>) {
    if (disabled || !manager) return;
    setPending(true);
    setError('');
    try {
      onSnapshot(await api<Snapshot>(`${path}/${endpoint}`, 'PATCH', body));
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Moderation action failed.');
    } finally {
      setPending(false);
    }
  }

  return (
    <details className={styles.panel}>
      <summary>Room moderation · {locked ? 'Locked' : 'Open to invites'}</summary>
      <div className={styles.body}>
        <p>
          {locked
            ? 'New participants cannot join while the room is locked.'
            : 'Participants need a valid invitation to enter.'}
        </p>
        {manager && (
          <button
            type="button"
            disabled={disabled}
            onClick={() => void change('moderation/lock', { locked: !locked })}
          >
            {locked ? 'Unlock room' : 'Lock room'}
          </button>
        )}
        <h3>Media permissions</h3>
        <p>Allowing a device never turns it on automatically.</p>
        <ul className={styles.list}>
          {snapshot.participants.map((participant) => {
            const canManage =
              manager &&
              participant.id !== snapshot.participantId &&
              participant.role !== 'owner' &&
              !(snapshot.participantRole === 'moderator' && participant.role === 'moderator');
            return (
              <li key={participant.id}>
                <strong>
                  {participant.name}
                  {participant.id === snapshot.participantId ? ' (you)' : ''}
                </strong>
                <div className={styles.fields}>
                  {sources.map(({ source, label }) => (
                    <label key={source}>
                      <input
                        type="checkbox"
                        checked={participant.mediaPermissions?.[source] !== false}
                        disabled={!canManage || disabled}
                        aria-label={`Allow ${label.toLowerCase()} for ${participant.name}`}
                        onChange={(event) =>
                          void change(`participants/${participant.id}/media`, {
                            source,
                            allowed: event.target.checked,
                          })
                        }
                      />
                      {label}
                    </label>
                  ))}
                </div>
              </li>
            );
          })}
        </ul>
        {manager && (
          <>
            <h3>Recent moderation</h3>
            {snapshot.moderationLog?.length ? (
              <ul className={styles.log}>
                {snapshot.moderationLog.map((event) => (
                  <li key={event.id}>
                    <span>
                      {event.actorName}: {event.action}
                      {event.targetName ? ` · ${event.targetName}` : ''}
                    </span>
                    <time dateTime={event.createdAt}>
                      {new Date(event.createdAt).toLocaleTimeString()}
                    </time>
                  </li>
                ))}
              </ul>
            ) : (
              <p>No moderation actions yet.</p>
            )}
          </>
        )}
        {pending && <p role="status">Saving moderation settings…</p>}
        {error && (
          <p role="alert" className={styles.error}>
            {error}
          </p>
        )}
      </div>
    </details>
  );
}
