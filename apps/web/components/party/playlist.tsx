import {
  LuChevronDown,
  LuChevronUp,
  LuFilm,
  LuList,
  LuPlay,
  LuPlus,
  LuTrash2,
} from 'react-icons/lu';
import type { Snapshot } from './protocol';
import styles from './party.module.css';

type Props = {
  queue: Snapshot['queue'];
  host: boolean;
  connected: boolean;
  busy: boolean;
  uploading: boolean;
  queueUploading: string;
  canSelect: boolean;
  autoNext: boolean;
  autoNextBusy?: boolean;
  onAutoNext: (value: boolean) => void;
  onAdd: (files: File[]) => void;
  onAction: (action: 'select' | 'move' | 'remove', id: string, direction?: number) => void;
};

export function Playlist({
  queue,
  host,
  connected,
  busy,
  uploading,
  queueUploading,
  canSelect,
  autoNext,
  autoNextBusy = false,
  onAutoNext,
  onAdd,
  onAction,
}: Props) {
  return (
    <section className={styles.playlist} aria-label="Playlist">
      <header className={styles.playlistHeader}>
        <div>
          <span className={styles.eyebrow}>UP NEXT</span>
          <h2>
            <LuList aria-hidden="true" /> Up next <small>{queue.length}</small>
          </h2>
        </div>
        {host && (
          <label className={styles.secondary}>
            <LuPlus aria-hidden="true" /> Add films
            <input
              aria-label="Add films to playlist"
              className={styles.fileInput}
              type="file"
              multiple
              accept=".mp4,.webm,.mkv,video/mp4,video/webm,video/x-matroska"
              disabled={uploading || !!queueUploading || busy || !connected}
              onChange={(event) => {
                const files = Array.from(event.target.files ?? []);
                event.target.value = '';
                onAdd(files);
              }}
            />
          </label>
        )}
      </header>
      {host && (
        <label className={styles.autoNext}>
          <input
            type="checkbox"
            checked={autoNext}
            disabled={!connected || busy || autoNextBusy}
            onChange={(event) => onAutoNext(event.target.checked)}
          />{' '}
          Automatically load the next ready film
        </label>
      )}
      {queueUploading && (
        <p className={styles.muted} role="status">
          Uploading {queueUploading}…
        </p>
      )}
      {queue.length === 0 ? (
        <div className={styles.queueEmpty}>
          <LuFilm aria-hidden="true" />
          <p className={styles.muted}>
            Make the night a little longer.{' '}
            {host ? 'Add more films to your queue.' : 'Your next films will appear here.'}
          </p>
        </div>
      ) : (
        <ol className={styles.queueList}>
          {queue.map((film, index) => {
            const complete = film.uploaded === film.size;
            return (
              <li key={film.id} className={styles.queueItem}>
                <span className={styles.queueNumber} aria-hidden="true">
                  <LuFilm />
                  {String(index + 1).padStart(2, '0')}
                </span>
                <div className={styles.queueName}>
                  <strong title={film.name}>{film.name}</strong>
                  <small>
                    {complete
                      ? film.type === 'video/x-matroska'
                        ? 'Uploaded · prepares when loaded'
                        : 'Ready to load'
                      : `${Math.floor((film.uploaded / film.size) * 100)}% uploaded · add same file to resume`}
                  </small>
                  {!complete && (
                    <progress
                      aria-label={`Upload progress: ${film.name}`}
                      value={film.uploaded}
                      max={film.size}
                    />
                  )}
                </div>
                <div className={styles.queueActions}>
                  <button
                    type="button"
                    title="Load film"
                    aria-label={`Load ${film.name}`}
                    disabled={!complete || !canSelect}
                    onClick={() => {
                      onAction('select', film.id);
                    }}
                  >
                    <LuPlay aria-hidden="true" />
                  </button>
                  {host && (
                    <>
                      <button
                        type="button"
                        title="Move up"
                        aria-label={`Move ${film.name} up`}
                        disabled={index === 0 || busy || !connected}
                        onClick={() => {
                          onAction('move', film.id, -1);
                        }}
                      >
                        <LuChevronUp aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        title="Move down"
                        aria-label={`Move ${film.name} down`}
                        disabled={index === queue.length - 1 || busy || !connected}
                        onClick={() => {
                          onAction('move', film.id, 1);
                        }}
                      >
                        <LuChevronDown aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        title="Remove film"
                        aria-label={`Remove ${film.name}`}
                        disabled={!!queueUploading || busy || !connected}
                        onClick={() => {
                          onAction('remove', film.id);
                        }}
                      >
                        <LuTrash2 aria-hidden="true" />
                      </button>
                    </>
                  )}
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
