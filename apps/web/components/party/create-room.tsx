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
  const [maxParticipants, setMaxParticipants] = useState('8');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !name.trim()) return;
    setBusy(true);
    setError('');
    try {
      const { id } = await api<{ id: string }>('/api/party/rooms', 'POST', {
        name,
        maxParticipants: Number(maxParticipants),
      });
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
            Different places. hello
            <span>One little cinema.</span>
          </h1>
          <p className={styles.description}>
            Pick a film, invite your favorite people, and share the moment. Every play, pause, laugh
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
              <LuVideo aria-hidden="true" /> Group voice, video &amp; screen sharing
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
            <span className={styles.eyebrow}>Your private room</span>
            <h2>Make a night of it.</h2>
            <p>Create a room, then invite up to seven people to watch together.</p>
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
            <label htmlFor="room-capacity">Room capacity</label>
            <select
              id="room-capacity"
              value={maxParticipants}
              onChange={(event) => setMaxParticipants(event.target.value)}
            >
              <option value="2">2 people</option>
              <option value="3">3 people</option>
              <option value="4">4 people</option>
              <option value="5">5 people</option>
              <option value="6">6 people</option>
              <option value="7">7 people</option>
              <option value="8">8 people</option>
            </select>
            <EntrySubmit disabled={busy || !name.trim()}>
              {busy ? 'Creating…' : 'Create a room'}
              {!busy && <LuArrowRight aria-hidden="true" />}
            </EntrySubmit>
            {error && (
              <p className={styles.error} role="alert">
                {error}
              </p>
            )}
            <small>Invite-only access · Up to 8 participants · Rooms expire after 24 hours</small>
          </form>
        </EntryCard>
      </section>
    </EntryShell>
  );
}
