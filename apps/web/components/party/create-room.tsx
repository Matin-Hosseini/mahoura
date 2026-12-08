'use client';

import { useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { LuArrowRight, LuFilm, LuHeart, LuRefreshCw, LuVideo } from 'react-icons/lu';
import { BrandArtwork } from '../brand/brand-mark';
import { EntryCard, EntryShell, EntrySubmit } from './entry-shell';
import { api } from './protocol';
import styles from './entry.module.css';

export function CreateRoom() {
  const router = useRouter();
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !name.trim()) return;
    setBusy(true);
    setError('');
    try {
      const { id } = await api<{ id: string }>('/api/party/rooms', 'POST', { name });
      router.push(`/room/${id}`);
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Could not create room.');
      setBusy(false);
    }
  }
  return (
    <EntryShell>
      <section className={styles.hero} aria-labelledby="home-title">
        <div className={styles.intro}>
          <span className={styles.eyebrow}>
            <LuHeart aria-hidden="true" /> Your private movie night
          </span>
          <h1 id="home-title">
            Different places.
            <span>One little cinema.</span>
          </h1>
          <p className={styles.description}>
            Pick a film, invite your favorite person, and share the moment. Every play, pause, laugh
            and heart, together.
          </p>
          <ul className={styles.features}>
            <li>
              <LuFilm aria-hidden="true" /> Your own films
            </li>
            <li>
              <LuRefreshCw aria-hidden="true" /> Shared playback
            </li>
            <li>
              <LuHeart aria-hidden="true" /> Live chat &amp; reactions
            </li>
            <li>
              <LuVideo aria-hidden="true" /> Private voice &amp; video
            </li>
          </ul>
        </div>
        <EntryCard>
          <form
            className={styles.form}
            onSubmit={(event) => {
              void create(event);
            }}
          >
            <BrandArtwork />
            <span className={styles.eyebrow}>Just the two of you</span>
            <h2>Make a night of it.</h2>
            <p>Create a room, then share your private invitation.</p>
            <label htmlFor="host-name">Your name</label>
            <input
              id="host-name"
              autoComplete="nickname"
              maxLength={40}
              required
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="What should we call you?"
            />
            <EntrySubmit disabled={busy || !name.trim()}>
              {busy ? 'Creating…' : 'Create a room'}
              {!busy && <LuArrowRight aria-hidden="true" />}
            </EntrySubmit>
            {error && (
              <p className={styles.error} role="alert">
                {error}
              </p>
            )}
            <small>Invite-only access · Rooms expire after 24 hours</small>
          </form>
        </EntryCard>
      </section>
    </EntryShell>
  );
}
