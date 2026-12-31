'use client';

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import {
  LuArrowRight,
  LuCheck,
  LuCopy,
  LuFilm,
  LuLogOut,
  LuSend,
  LuUpload,
  LuUserMinus,
  LuUsers,
} from 'react-icons/lu';
import {
  api,
  ApiError,
  chunkSize,
  emojis,
  roomPath,
  videoFingerprint,
  videoType,
  type Snapshot,
} from './protocol';
import styles from './party.module.css';
import { followRoom } from './room-stream';
import { observeBuffering, playbackPlan } from './playback-sync';
import { RoomClock } from './room-clock';
import { AdaptiveCinemaPlayer } from './adaptive-cinema-player';
import { Playlist } from './playlist';
import { CallPanel } from './call-panel';
import { RoomModeration } from './room-moderation';
import { BrandArtwork, BrandMark } from '../brand/brand-mark';
import { EntryCard, EntryShell, EntrySubmit } from './entry-shell';
import entryStyles from './entry.module.css';
import { BottomToolbar, bottomToolbarIcons } from './bottom-toolbar';
import { ShineBorder } from '../ui/shine-border';
import { RippleButton } from '../ui/ripple-button';

export function WatchRoom({ id }: { id: string }) {
  const router = useRouter();
  const path = roomPath(id);
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [invite, setInvite] = useState('');
  const [name, setName] = useState('');
  const [booting, setBooting] = useState(true);
  const [connected, setConnected] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [progress, setProgress] = useState(0);
  const [message, setMessage] = useState('');
  const [blocked, setBlocked] = useState(false);
  const [expiredHold, setExpiredHold] = useState<number>();
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const playerSection = useRef<HTMLElement>(null);
  const playlistSection = useRef<HTMLDivElement>(null);
  const chatSection = useRef<HTMLElement>(null);
  const [autoNextBusy, setAutoNextBusy] = useState(false);
  const [queueUploading, setQueueUploading] = useState('');
  const [queueBusy, setQueueBusy] = useState(false);
  const queueLock = useRef(false);
  const messages = useRef<HTMLDivElement>(null);
  const followChat = useRef(true);
  const [copied, setCopied] = useState(false);
  const video = useRef<HTMLVideoElement>(null);
  const current = useRef<Snapshot | null>(null);
  const received = useRef(0);
  const clock = useRef(new RoomClock());
  const live = useRef(false);
  const realign = useRef(true);
  const bufferQueue = useRef(Promise.resolve());
  const command = useRef(false);
  const completionPending = useRef(false);
  const uploadLock = useRef(false);
  const uploadAbort = useRef<AbortController | null>(null);
  const typingActive = useRef(false);
  const typingLastSent = useRef(0);
  const typingTimer = useRef<number | null>(null);
  const typingQueue = useRef<Promise<void>>(Promise.resolve());
  const typingSequence = useRef(0);

  const accept = useCallback((value: Snapshot) => {
    if (
      current.current &&
      (value.revision < current.current.revision ||
        (value.revision === current.current.revision &&
          value.serverNow < current.current.serverNow))
    )
      return false;
    const previous = current.current?.playback;
    if (
      previous?.revision !== value.playback.revision ||
      previous.changedAt !== value.playback.changedAt
    )
      realign.current = true;
    current.current = value;
    received.current = performance.now();
    setSnapshot(value);
    return true;
  }, []);
  const report = (error: unknown) =>
    setError(error instanceof Error ? error.message : 'Something went wrong.');
  const publishTyping = useCallback(
    (typing: boolean) => {
      // Serialize requests, but discard superseded signals that have not started yet.
      const sequence = ++typingSequence.current;
      typingQueue.current = typingQueue.current
        .catch(() => undefined)
        .then(async () => {
          if (sequence !== typingSequence.current) return;
          await api<{ ok: boolean }>(
            `${path}/typing`,
            'POST',
            { typing },
            AbortSignal.timeout(2000),
          );
        })
        .catch(() => undefined);
    },
    [path],
  );
  const stopTyping = useCallback(() => {
    if (typingTimer.current !== null) window.clearTimeout(typingTimer.current);
    typingTimer.current = null;
    if (!typingActive.current) return;
    typingActive.current = false;
    publishTyping(false);
  }, [publishTyping]);
  const updateTyping = useCallback(
    (value: string) => {
      if (!value.trim()) {
        stopTyping();
        return;
      }
      const now = Date.now();
      if (!typingActive.current || now - typingLastSent.current >= 1600) {
        typingActive.current = true;
        typingLastSent.current = now;
        publishTyping(true);
      }
      if (typingTimer.current !== null) window.clearTimeout(typingTimer.current);
      typingTimer.current = window.setTimeout(stopTyping, 2400);
    },
    [publishTyping, stopTyping],
  );

  useEffect(() => {
    let active = true;
    // The invite is a fragment, never part of HTTP requests or referrer URLs.
    const secret = new URLSearchParams(location.hash.slice(1)).get('invite') ?? '';
    void api<Snapshot>(path)
      .then((value) => {
        if (!active) return;
        accept(value);
        history.replaceState(null, '', location.pathname);
      })
      .catch(() => {
        if (active) setInvite(secret);
      })
      .finally(() => {
        if (active) setBooting(false);
      });
    return () => {
      active = false;
    };
  }, [path, accept]);

  const joined = snapshot !== null;
  useEffect(() => {
    if (!joined) return;
    const heartbeat = () => {
      void api<{ ok: boolean }>(`${path}/presence`, 'POST', {}, AbortSignal.timeout(5000)).catch(
        () => undefined,
      );
    };
    heartbeat();
    const timer = window.setInterval(heartbeat, 60_000);
    return () => window.clearInterval(timer);
  }, [joined, path]);

  useEffect(() => {
    if (!joined) return;
    return followRoom(path, {
      accept,
      connection(online) {
        live.current = online;
        if (!online) {
          clock.current.reset();
          realign.current = true;
          const element = video.current;
          if (element) {
            element.playbackRate = 1;
            element.pause();
          }
        }
        setConnected(online);
      },
      ended(message) {
        current.current = null;
        setError(message);
        setSnapshot(null);
      },
    });
  }, [joined, path, accept]);

  useEffect(() => {
    if (!connected) return;
    const controller = new AbortController();
    let timer: number | undefined;
    let initial = 3;
    async function sample() {
      const sent = performance.now();
      try {
        const response = await api<{ serverReceived?: number; serverNow: number }>(
          `${path}/clock`,
          'GET',
          undefined,
          AbortSignal.any([controller.signal, AbortSignal.timeout(2000)]),
        );
        if (!controller.signal.aborted)
          clock.current.add(sent, performance.now(), response.serverNow, response.serverReceived);
      } catch {
        // The latest SSE snapshot remains the fallback if clock probes fail.
      } finally {
        if (!controller.signal.aborted)
          timer = window.setTimeout(() => void sample(), --initial > 0 ? 250 : 15_000);
      }
    }
    void sample();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [connected, path]);

  const version = snapshot?.video?.version;
  const revision = snapshot?.playback.revision;
  const playing = snapshot?.playback.playing;
  const holdUntil = snapshot?.playback.buffering?.length ? snapshot.playback.changedAt : undefined;
  const startAt = snapshot?.playback.playing ? snapshot.playback.changedAt : undefined;
  const waitingForMe = !!snapshot?.playback.buffering?.includes(snapshot.participantId);
  const groupPlayback = (snapshot?.participants.length ?? 0) > 1;
  useEffect(() => {
    const element = video.current;
    if (
      !element ||
      !connected ||
      !playing ||
      (!groupPlayback && !waitingForMe) ||
      blocked ||
      version === undefined ||
      revision === undefined
    )
      return;
    return observeBuffering(
      element,
      (waiting) => {
        // Preserve waiting -> ready order even when the first POST is slow.
        bufferQueue.current = bufferQueue.current.then(async () => {
          if (
            !live.current ||
            current.current?.playback.revision !== revision ||
            current.current.video?.version !== version
          )
            return;
          await api(
            `${path}/playback/buffering`,
            'POST',
            {
              waiting,
              version,
              expectedPlaybackRevision: revision,
            },
            AbortSignal.timeout(3000),
          ).catch(() => undefined);
        });
      },
      waitingForMe,
    );
  }, [connected, playing, blocked, path, revision, version, waitingForMe, groupPlayback]);

  const startLocal = useCallback((element: HTMLVideoElement) => {
    void element
      .play()
      .then(() => {
        if (video.current === element) setBlocked(false);
      })
      .catch((failure: unknown) => {
        // pause() and changing the source can interrupt a pending play().
        if (
          video.current === element &&
          failure instanceof Error &&
          failure.name === 'NotAllowedError'
        )
          setBlocked(true);
      });
  }, []);

  const synchronize = useCallback(() => {
    const element = video.current;
    const state = current.current;
    if (
      !live.current ||
      !element ||
      !state?.video?.ready ||
      element.readyState < 1 ||
      command.current ||
      !(element.getAttribute('data-film-src') ?? element.getAttribute('src'))?.endsWith(
        `?v=${state.video.version}`,
      )
    )
      return;
    const localNow = performance.now();
    const now = clock.current.now(localNow, state.serverNow + localNow - received.current);
    const plan = playbackPlan(state.playback, now, element, realign.current);
    realign.current = false;
    if (!plan.play && !element.paused) element.pause();
    if (plan.seek) element.currentTime = plan.target;
    if (element.playbackRate !== plan.rate) element.playbackRate = plan.rate;
    if (plan.play && !element.ended && element.paused && !blocked) startLocal(element);
  }, [blocked, startLocal]);
  useEffect(() => {
    synchronize();
  }, [snapshot, connected, synchronize]);
  useEffect(() => {
    const state = current.current;
    if (!connected || startAt === undefined || !state) return;
    const localNow = performance.now();
    const now = clock.current.now(localNow, state.serverNow + localNow - received.current);
    const remaining = startAt - now;
    if (remaining <= 0) return;
    const timeout = window.setTimeout(() => {
      if (holdUntil === startAt) setExpiredHold(startAt);
      synchronize();
    }, remaining);
    return () => window.clearTimeout(timeout);
  }, [connected, holdUntil, startAt, synchronize]);
  useEffect(() => {
    if (!connected) return;
    const timer = window.setInterval(synchronize, 200);
    return () => window.clearInterval(timer);
  }, [connected, synchronize]);
  useEffect(() => () => stopTyping(), [stopTyping]);
  useEffect(() => () => uploadAbort.current?.abort(), []);

  const lastChat = snapshot?.chat.at(-1)?.id;
  const typingNames = snapshot
    ? snapshot.participants
        .filter(
          (participant) =>
            participant.id !== snapshot.participantId &&
            snapshot.typing.participants.includes(participant.id),
        )
        .map((participant) => participant.name)
    : [];
  const typingKey = typingNames.join('|');
  useEffect(() => {
    const list = messages.current;
    if (list && followChat.current) list.scrollTop = list.scrollHeight;
  }, [lastChat, typingKey]);

  async function join(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api(`${path}/join`, 'POST', { invite, name });
      accept(await api<Snapshot>(path));
      history.replaceState(null, '', location.pathname);
      setInvite('');
    } catch (error) {
      report(error);
    } finally {
      setBusy(false);
    }
  }

  async function upload(file: File) {
    if (uploadLock.current || queueLock.current) return;
    uploadLock.current = true;
    const controller = new AbortController();
    uploadAbort.current = controller;
    setUploading(true);
    setError('');
    try {
      const type = videoType(file.name);
      if (!type || file.size < 1 || file.size > 5 * 1024 ** 3)
        throw new Error('Choose an MP4, WebM or MKV file up to 5 GiB.');
      const state = await api<Snapshot>(
        `${path}/video`,
        'POST',
        {
          name: file.name,
          size: file.size,
          type,
          fingerprint: await videoFingerprint(file),
        },
        controller.signal,
      );
      accept(state);
      if (!state.video) throw new Error('Video reservation is missing.');
      const version = state.video.version;
      let offset = state.video.uploaded;
      setProgress(offset / file.size);
      while (offset < file.size) {
        const chunk = file.slice(offset, offset + chunkSize);
        const response = await fetch(`${path}/video?offset=${offset}&v=${version}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/octet-stream' },
          body: chunk,
          signal: controller.signal,
        });
        if (!response.ok) throw new Error('Upload interrupted. Select the same file to resume.');
        const result = (await response.json()) as { uploaded: number };
        if (result.uploaded !== offset + chunk.size) throw new Error('Unexpected upload offset.');
        offset = result.uploaded;
        setProgress(offset / file.size);
      }
      accept(await api<Snapshot>(path, 'GET', undefined, controller.signal));
    } catch (error) {
      if (!controller.signal.aborted) report(error);
    } finally {
      if (uploadAbort.current === controller) uploadAbort.current = null;
      uploadLock.current = false;
      setUploading(false);
    }
  }

  async function cancelUpload() {
    const state = current.current;
    if (
      !state?.permissions.manageMedia ||
      !state.video ||
      state.video.ready ||
      state.video.uploaded >= state.video.size ||
      busy
    )
      return;
    if (!window.confirm('Cancel the current upload and remove its partial file?')) return;
    uploadAbort.current?.abort();
    setBusy(true);
    setError('');
    try {
      accept(await api<Snapshot>(`${path}/video?v=${state.video.version}`, 'DELETE'));
      setProgress(0);
    } catch (error) {
      report(error);
    } finally {
      setBusy(false);
    }
  }

  async function enqueue(files: File[]) {
    if (uploadLock.current || queueLock.current || !files.length) return;
    queueLock.current = true;
    setError('');
    try {
      for (const file of files) {
        setQueueUploading(file.name);
        const type = videoType(file.name);
        if (!type || file.size < 1 || file.size > 5 * 1024 ** 3)
          throw new Error('Choose MP4, WebM or MKV files up to 5 GiB each.');
        const item = await api<{ id: string; uploaded: number }>(`${path}/queue`, 'POST', {
          name: file.name,
          size: file.size,
          type,
          fingerprint: await videoFingerprint(file),
        });
        let offset = item.uploaded;
        accept(await api<Snapshot>(path));
        while (offset < file.size) {
          const chunk = file.slice(offset, offset + chunkSize);
          const response = await fetch(`${path}/queue/${item.id}?offset=${offset}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/octet-stream' },
            body: chunk,
          });
          if (!response.ok)
            throw new Error('Upload interrupted. Add the same file again to resume.');
          const result = (await response.json()) as { uploaded: number };
          if (result.uploaded !== offset + chunk.size) throw new Error('Unexpected upload offset.');
          offset = result.uploaded;
        }
        const state = await api<Snapshot>(path);
        accept(state);
        // Adding a batch to an empty room loads the first uploaded film; the
        // remaining files continue uploading while that film is available.
        const first = state.queue[0];
        if (!state.video && first && first.uploaded === first.size) {
          accept(
            await api<Snapshot>(`${path}/queue/select`, 'POST', {
              id: first.id,
              version: state.videoVersion ?? 0,
            }),
          );
        }
      }
    } catch (error) {
      report(error);
    } finally {
      queueLock.current = false;
      setQueueUploading('');
    }
  }

  async function queueAction(
    action: 'select' | 'move' | 'remove',
    filmId: string,
    direction?: number,
  ) {
    const state = current.current;
    if (!state || command.current || queueBusy) return;
    if (action !== 'select' && !state.permissions.manageMedia) return;
    if (action === 'remove' && queueLock.current) return;
    if (action === 'select' && uploadLock.current) return;
    if (
      action === 'select' &&
      state.video?.ready &&
      !state.video.completed &&
      !window.confirm('Start this film now? The current film will be removed.')
    )
      return;
    command.current = true;
    setQueueBusy(true);
    setError('');
    try {
      if (action === 'select') {
        accept(
          await api<Snapshot>(`${path}/queue/select`, 'POST', {
            id: filmId,
            version: state.video?.version ?? state.videoVersion ?? 0,
          }),
        );
      } else if (action === 'move') {
        accept(await api<Snapshot>(`${path}/queue/move`, 'POST', { id: filmId, direction }));
      } else {
        accept(await api<Snapshot>(`${path}/queue/${filmId}`, 'DELETE'));
      }
    } catch (error) {
      report(error);
    } finally {
      command.current = false;
      setQueueBusy(false);
      if (completionPending.current) {
        completionPending.current = false;
        if (current.current?.video?.version === state.video?.version && video.current?.ended)
          void control(false, undefined, true);
      }
      synchronize();
    }
  }

  async function control(playing: boolean, at?: number, completed = false) {
    const element = video.current;
    const state = current.current;
    if (
      !element ||
      !state?.video?.ready ||
      !(element.getAttribute('data-film-src') ?? element.getAttribute('src'))?.endsWith(
        `?v=${state.video.version}`,
      )
    )
      return;
    if (!live.current) return;
    const version = state.video.version;
    if (command.current) {
      if (completed) completionPending.current = true;
      return;
    }
    command.current = true;
    setBusy(true);
    setError('');
    const next = Math.max(0, Math.min(element.duration || 0, at ?? element.currentTime));
    // A user gesture can unlock autoplay, but the authoritative scheduled
    // anchor controls actual start. Pause locally until the command settles.
    if (at !== undefined) element.currentTime = next;
    element.playbackRate = 1;
    if (playing && element.paused) startLocal(element);
    element.pause();
    try {
      const updated = await api<Snapshot>(
        `${path}/playback`,
        'POST',
        {
          playing,
          position: next,
          completed,
          scheduled: playing,
          version,
          expectedPlaybackRevision: state.playback.revision,
        },
        AbortSignal.timeout(8000),
      );
      accept(updated);
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        try {
          accept(await api<Snapshot>(path));
          setError('The room changed while your command was being sent. Latest state restored.');
        } catch (refreshError) {
          report(refreshError);
        }
      } else {
        report(error);
      }
    } finally {
      command.current = false;
      realign.current = true;
      setBusy(false);
      const shouldComplete = completionPending.current;
      completionPending.current = false;
      if (
        shouldComplete &&
        !completed &&
        current.current?.video?.version === version &&
        video.current?.ended
      )
        void control(false, undefined, true);
      else synchronize();
    }
  }

  async function changeAutoNext(enabled: boolean) {
    if (!current.current?.permissions.manageMedia || !live.current || autoNextBusy) return;
    setAutoNextBusy(true);
    setError('');
    try {
      accept(await api<Snapshot>(`${path}/playback/auto-next`, 'PATCH', { enabled }));
    } catch (reason) {
      report(reason);
    } finally {
      setAutoNextBusy(false);
    }
  }

  function unlock() {
    const element = video.current;
    if (!element || !live.current) return;
    void element
      .play()
      .then(() => {
        setBlocked(false);
        if (!live.current || !current.current?.playback.playing) element.pause();
        synchronize();
      })
      .catch(() => setBlocked(true));
  }

  async function send(kind: 'chat' | 'reaction', content: string) {
    if (kind === 'chat') stopTyping();
    setError('');
    try {
      if (kind === 'chat') await typingQueue.current;
      await api(`${path}/${kind}`, 'POST', { content });
      if (kind === 'chat') setMessage((previous) => (previous === content ? '' : previous));
    } catch (error) {
      report(error);
    }
  }

  async function copyInvite(role: 'participant' | 'moderator' = 'participant') {
    if (!snapshot?.permissions.createInvites) return;
    setError('');
    try {
      let inviteToken = role === 'participant' ? snapshot.invite : undefined;
      if (!inviteToken) {
        const remaining = Math.max(1, snapshot.maxParticipants - snapshot.participants.length);
        const created = await api<{ invite: string }>(`${path}/invites`, 'POST', {
          maxUses: Math.min(7, remaining),
          expiresInMinutes: 1440,
          role,
        });
        inviteToken = created.invite;
        accept(await api<Snapshot>(path));
      }
      const url = `${location.origin}/room/${id}#invite=${inviteToken}`;
      await navigator.clipboard.writeText(url);
      setCopied(true);
    } catch (error) {
      report(error);
    }
  }

  async function revokeInvite(inviteId: string) {
    try {
      await api(`${path}/invites/${inviteId}`, 'DELETE');
      accept(await api<Snapshot>(path));
    } catch (error) {
      report(error);
    }
  }

  async function removeParticipant(participantId: string) {
    if (!window.confirm('Remove this participant from the room?')) return;
    try {
      await api(`${path}/participants/${participantId}`, 'DELETE');
      accept(await api<Snapshot>(path));
    } catch (error) {
      report(error);
    }
  }

  async function changeParticipantRole(participantId: string, role: string) {
    if (role === 'owner' && !window.confirm('Transfer room ownership to this participant?')) return;
    try {
      accept(await api<Snapshot>(`${path}/participants/${participantId}/role`, 'PATCH', { role }));
    } catch (error) {
      report(error);
    }
  }

  async function leaveRoom() {
    if (!window.confirm('Leave this room? You will need a new invitation to rejoin.')) return;
    try {
      await api(`${path}/leave`, 'POST', {});
      router.replace('/');
    } catch (error) {
      report(error);
    }
  }

  async function closeRoom() {
    if (!window.confirm('End this room and delete all uploaded films and chat?')) return;
    try {
      await api(path, 'DELETE');
      router.replace('/');
    } catch (error) {
      report(error);
    }
  }

  function scrollTo(section: { current: HTMLElement | HTMLDivElement | null }) {
    const behavior = window.matchMedia('(prefers-reduced-motion: reduce)').matches
      ? 'auto'
      : 'smooth';
    section.current?.scrollIntoView({ behavior, block: 'start' });
  }

  if (booting)
    return (
      <EntryShell>
        <div className={entryStyles.loading}>
          <BrandArtwork />
          <p role="status">Opening your cinema…</p>
        </div>
      </EntryShell>
    );
  if (!snapshot)
    return (
      <EntryShell>
        <section className={entryStyles.join} aria-labelledby="join-title">
          <EntryCard>
            <form
              className={entryStyles.form}
              onSubmit={(event) => {
                void join(event);
              }}
            >
              <BrandArtwork />
              <span className={entryStyles.eyebrow}>You are invited</span>
              <h1 id="join-title">Join the movie night.</h1>
              {invite ? (
                <>
                  <p>Your movie night is waiting. Make yourself at home.</p>
                  <label htmlFor="guest-name">Your name</label>
                  <input
                    id="guest-name"
                    autoComplete="nickname"
                    maxLength={40}
                    required
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                  />
                  <EntrySubmit disabled={busy || !name.trim()}>
                    {busy ? 'Joining…' : 'Join private room'}
                    <LuArrowRight aria-hidden="true" />
                  </EntrySubmit>
                </>
              ) : (
                <p>A valid invitation is required. Ask the host for a new link.</p>
              )}
              {error && (
                <p className={entryStyles.error} role="alert">
                  {error}
                </p>
              )}
              <small>Private by invitation · Up to 8 participants per room</small>
            </form>
          </EntryCard>
        </section>
      </EntryShell>
    );
  const host = snapshot.permissions.manageMedia;
  const owner = snapshot.participantRole === 'owner';
  const waitingNames = snapshot.participants
    .filter((member) => snapshot.playback.buffering?.includes(member.id))
    .map((member) => member.name);
  const syncStatus = !connected
    ? 'Reconnecting to the room…'
    : !waitingNames.length || expiredHold === holdUntil
      ? ''
      : waitingForMe
        ? 'Your video is buffering. The room is waiting…'
        : waitingNames.length > 2
          ? `Waiting for ${waitingNames.length} viewers…`
          : `Waiting for ${waitingNames.join(' and ')}…`;
  const ready = !!snapshot.video?.ready;
  const processing = !!snapshot.video?.processing;
  const failed = !!snapshot.video?.failed;
  const queue = snapshot.queue ?? [];
  const nextFilm = queue[0];
  const canSelect =
    !uploading && !busy && !queueBusy && connected && (!snapshot.video || ready || failed);
  const canNext = canSelect && !!nextFilm && nextFilm.uploaded === nextFilm.size;
  const reactionOverlay = (
    <div className={styles.floating} aria-live="off">
      {snapshot.reactions.map((reaction) => (
        <span key={reaction.id} className={styles.floatEmoji}>
          {reaction.content}
        </span>
      ))}
    </div>
  );
  const toolbarItems = [
    { label: 'Cinema', icon: bottomToolbarIcons.cinema, onClick: () => scrollTo(playerSection) },
    {
      label: 'Playlist',
      icon: bottomToolbarIcons.playlist,
      onClick: () => scrollTo(playlistSection),
    },
    { label: 'Chat', icon: bottomToolbarIcons.chat, onClick: () => scrollTo(chatSection) },
    ...(snapshot.permissions.createInvites
      ? [
          {
            label: copied ? 'Copied' : 'Invite',
            icon: bottomToolbarIcons.invite,
            onClick: () => {
              void copyInvite();
            },
          },
        ]
      : []),
  ];
  return (
    <main className={styles.room}>
      <header className={styles.topbar}>
        <div className={styles.headerBrand}>
          <BrandMark />
          <span className={styles.headerDivider} aria-hidden="true" />
          <div className={styles.headerIdentity}>
            <span className={styles.eyebrow}>YOUR LITTLE CINEMA</span>
            <h1>{snapshot.participants.map((participant) => participant.name).join(' · ')}</h1>
          </div>
          <div className={styles.status} role="status">
            <i className={connected ? styles.online : styles.offline} aria-hidden="true" />
            {connected ? 'Live room' : 'Reconnecting…'}
          </div>
        </div>
        <div className={styles.topbarActions}>
          {snapshot.permissions.createInvites && (
            <RippleButton
              type="button"
              className={styles.secondary}
              rippleColor="rgba(255,179,182,0.42)"
              title="Copy private invitation"
              onClick={() => {
                void copyInvite();
              }}
            >
              {copied ? <LuCheck aria-hidden="true" /> : <LuCopy aria-hidden="true" />}
              {copied ? 'Copied' : 'Copy invite'}
            </RippleButton>
          )}
          {owner && (
            <RippleButton
              type="button"
              className={styles.endRoom}
              rippleColor="rgba(255,180,171,0.38)"
              onClick={() => {
                void closeRoom();
              }}
            >
              <LuLogOut aria-hidden="true" /> End room
            </RippleButton>
          )}
          {!owner && (
            <RippleButton
              type="button"
              className={styles.secondary}
              rippleColor="rgba(255,179,182,0.42)"
              onClick={() => {
                void leaveRoom();
              }}
            >
              <LuLogOut aria-hidden="true" /> Leave room
            </RippleButton>
          )}
        </div>
      </header>

      {error && (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      )}

      <div className={styles.roomGrid}>
        <section ref={playerSection} className={styles.cinema} aria-label="Cinema screen">
          {host && snapshot.video && !ready && snapshot.video.uploaded < snapshot.video.size && (
            <button
              type="button"
              className={styles.secondary}
              disabled={!connected || busy}
              onClick={() => void cancelUpload()}
            >
              Cancel upload
            </button>
          )}
          {ready ? (
            <AdaptiveCinemaPlayer
              key={`${id}:${snapshot.video?.version}`}
              video={video}
              src={`${path}/video?v=${snapshot.video?.version ?? 0}`}
              title={snapshot.video?.name ?? 'Film'}
              hlsStatus={snapshot.video?.hlsStatus}
              roomPath={path}
              version={snapshot.video?.version ?? 0}
              onPrepared={accept}
              host={host}
              serverCompletes={typeof snapshot.video?.duration === 'number'}
              playing={snapshot.playback.playing}
              disabled={busy || queueBusy || !connected}
              connected={connected}
              blocked={blocked && connected}
              syncStatus={syncStatus}
              volume={volume}
              muted={muted}
              canNext={canNext}
              onControl={(playing, at, completed) => {
                void control(playing, at, completed);
              }}
              onUnlock={unlock}
              onSync={() => {
                setBlocked(false);
                synchronize();
              }}
              onVolume={(value, silence) => {
                setVolume(value);
                setMuted(silence);
                if (video.current) {
                  video.current.volume = value;
                  video.current.muted = silence;
                }
              }}
              onNext={() => {
                if (nextFilm) void queueAction('select', nextFilm.id);
              }}
              onError={setError}
            >
              {reactionOverlay}
            </AdaptiveCinemaPlayer>
          ) : (
            <div className={styles.screen}>
              {!snapshot.video && !uploading && (
                <ShineBorder
                  shineColor={['#E11D48', '#FFB3B6', '#FFB95F']}
                  duration={22}
                  aria-hidden="true"
                />
              )}
              <div className={styles.empty}>
                <LuFilm className={styles.screenIcon} aria-hidden="true" />
                <h2>
                  {uploading
                    ? 'Uploading your film…'
                    : failed
                      ? 'Could not prepare this film'
                      : processing
                        ? 'Preparing your MKV…'
                        : snapshot.video
                          ? 'Waiting for the rest of the upload'
                          : 'The screen is yours.'}
                </h2>
                <p>
                  {failed
                    ? 'Choose a different video or a compatible MP4.'
                    : processing
                      ? 'Upload complete. Converting to a browser-friendly MP4; keep the server running.'
                      : host
                        ? 'Upload an MP4, WebM or MKV (up to 5 GiB).'
                        : 'Waiting for the host to upload a film.'}
                </p>
                {host && !uploading && !processing && (
                  <label className={styles.primary}>
                    <LuUpload aria-hidden="true" />
                    {failed
                      ? 'Choose another film'
                      : snapshot.video
                        ? 'Resume same file'
                        : 'Choose a video'}
                    <input
                      disabled={uploading || !!queueUploading || busy || queueBusy || !connected}
                      type="file"
                      aria-label="Choose current film"
                      accept=".mp4,.webm,.mkv,video/mp4,video/webm,video/x-matroska"
                      className={styles.fileInput}
                      onChange={(event) => {
                        const file = event.target.files?.[0];
                        if (file) void upload(file);
                        event.target.value = '';
                      }}
                    />
                  </label>
                )}
                {(uploading || snapshot.video) && !processing && !failed && (
                  <div className={styles.progress}>
                    <progress
                      value={
                        uploading
                          ? progress
                          : (snapshot.video?.uploaded ?? 0) / (snapshot.video?.size || 1)
                      }
                      max={1}
                    />
                    <small>
                      {Math.round(
                        100 *
                          (uploading
                            ? progress
                            : (snapshot.video?.uploaded ?? 0) / (snapshot.video?.size || 1)),
                      )}
                      % uploaded
                    </small>
                  </div>
                )}
              </div>
              {reactionOverlay}
            </div>
          )}

          <section className={styles.filmShelf} aria-label="Now showing and up next">
            <div className={styles.filmInfo}>
              <div>
                <span className={styles.eyebrow}>NOW SHOWING</span>
                <h2>{snapshot.video?.name ?? 'No film selected'}</h2>
                {snapshot.video?.completed && !host && (
                  <small className={styles.nextFilmHint}>
                    The film has ended. Replay or choose the next queued film.
                  </small>
                )}
              </div>
              {snapshot.video?.completed ? (
                host ? (
                  <label className={styles.secondary}>
                    <LuUpload aria-hidden="true" /> Choose next film
                    <input
                      disabled={uploading || !!queueUploading || busy || queueBusy || !connected}
                      type="file"
                      aria-label="Choose current film"
                      accept=".mp4,.webm,.mkv,video/mp4,video/webm,video/x-matroska"
                      className={styles.fileInput}
                      onChange={(event) => {
                        const file = event.target.files?.[0];
                        if (file) void upload(file);
                        event.target.value = '';
                      }}
                    />
                  </label>
                ) : (
                  <span className={styles.filmStatus}>Finished</span>
                )
              ) : (
                <span className={styles.filmStatus}>
                  {ready
                    ? syncStatus
                      ? 'Syncing'
                      : snapshot.playback.playing
                        ? 'Playing'
                        : 'Paused'
                    : processing
                      ? 'Preparing film'
                      : failed
                        ? 'Preparation failed'
                        : snapshot.video
                          ? 'Awaiting upload'
                          : 'Waiting for a film'}
                </span>
              )}
            </div>
            <div ref={playlistSection} className={styles.playlistSlot}>
              <Playlist
                queue={queue}
                host={host}
                connected={connected}
                busy={busy || queueBusy}
                uploading={uploading}
                queueUploading={queueUploading}
                canSelect={canSelect}
                autoNext={snapshot.autoNext ?? true}
                onAutoNext={(enabled) => void changeAutoNext(enabled)}
                autoNextBusy={autoNextBusy}
                onAdd={(files) => {
                  void enqueue(files);
                }}
                onAction={(action, id, direction) => {
                  void queueAction(action, id, direction);
                }}
              />
            </div>
          </section>
        </section>

        <aside className={styles.sidebar} aria-label="Room companion">
          <section className={styles.participants} aria-label="Room participants">
            <header>
              <div>
                <span className={styles.eyebrow}>THE MOVIE NIGHT</span>
                <h2>
                  <LuUsers aria-hidden="true" /> Participants
                </h2>
              </div>
              <small>
                {snapshot.participants.length}/{snapshot.maxParticipants}
              </small>
            </header>
            <ul>
              {snapshot.participants.map((participant) => (
                <li key={participant.id}>
                  <span className={styles.participantIdentity}>
                    <strong>
                      {participant.name}
                      {participant.id === snapshot.participantId ? ' (you)' : ''}
                    </strong>
                    <small>
                      {participant.role === 'owner'
                        ? 'Owner'
                        : participant.role === 'moderator'
                          ? 'Moderator'
                          : 'Participant'}
                    </small>
                  </span>
                  {snapshot.permissions.manageParticipants &&
                    participant.id !== snapshot.participantId &&
                    participant.role !== 'owner' &&
                    !(
                      snapshot.participantRole === 'moderator' && participant.role === 'moderator'
                    ) && (
                      <span className={styles.participantActions}>
                        {owner && (
                          <select
                            aria-label={`Role for ${participant.name}`}
                            value={participant.role}
                            onChange={(event) =>
                              void changeParticipantRole(participant.id, event.target.value)
                            }
                          >
                            <option value="participant">Participant</option>
                            <option value="moderator">Moderator</option>
                            <option value="owner">Transfer owner</option>
                          </select>
                        )}
                        <button
                          type="button"
                          aria-label={`Remove ${participant.name}`}
                          onClick={() => void removeParticipant(participant.id)}
                        >
                          <LuUserMinus aria-hidden="true" />
                        </button>
                      </span>
                    )}
                </li>
              ))}
            </ul>
            {snapshot.permissions.createInvites && (
              <div className={styles.inviteActions}>
                <RippleButton
                  type="button"
                  className={styles.secondary}
                  onClick={() => void copyInvite()}
                >
                  {copied ? <LuCheck aria-hidden="true" /> : <LuCopy aria-hidden="true" />}
                  {copied ? 'Invite copied' : 'Create & copy invite'}
                </RippleButton>
                {owner && (
                  <RippleButton
                    type="button"
                    className={styles.secondary}
                    onClick={() => void copyInvite('moderator')}
                  >
                    <LuCopy aria-hidden="true" /> Invite moderator
                  </RippleButton>
                )}
              </div>
            )}
            {snapshot.permissions.manageParticipants && snapshot.invites.length > 0 && (
              <div className={styles.inviteList}>
                <small>Invitations</small>
                {snapshot.invites.map((item) => (
                  <div key={item.id}>
                    <span>
                      {item.role} · {item.uses}/{item.maxUses} uses
                      {item.revoked ? ' · revoked' : ''}
                    </span>
                    {!item.revoked && (
                      <button type="button" onClick={() => void revokeInvite(item.id)}>
                        Revoke
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </section>
          <RoomModeration
            key={`moderation:${id}:${snapshot.participantId}`}
            path={path}
            snapshot={snapshot}
            connected={connected}
            onSnapshot={accept}
          />
          {snapshot.permissions.groupCall ? (
            <CallPanel
              key={`call:${id}:${snapshot.participantId}`}
              path={path}
              name={
                snapshot.participants.find(
                  (participant) => participant.id === snapshot.participantId,
                )?.name ?? 'Participant'
              }
              connected={connected}
              maxParticipants={snapshot.maxParticipants}
              mediaPermissions={
                snapshot.participants.find((person) => person.id === snapshot.participantId)
                  ?.mediaPermissions
              }
            />
          ) : (
            <p className={styles.groupCallNotice} role="status">
              Group audio and video are not configured on this server yet. Shared playback, chat and
              reactions remain available to everyone in this room.
            </p>
          )}
          <section ref={chatSection} id="room-chat" className={styles.chat} aria-label="Room chat">
            <header>
              <div>
                <span className={styles.eyebrow}>WATCH TOGETHER</span>
                <h2>Room chat</h2>
              </div>
              <small>{snapshot.participants.length} in room</small>
            </header>
            <div
              ref={messages}
              className={styles.messages}
              role="log"
              aria-live="polite"
              onScroll={(event) => {
                const list = event.currentTarget;
                followChat.current = list.scrollHeight - list.scrollTop - list.clientHeight < 60;
              }}
            >
              {snapshot.chat.length ? (
                snapshot.chat.map((event) => (
                  <article
                    key={event.id}
                    className={
                      event.participant_id === snapshot.participantId ? styles.mine : styles.theirs
                    }
                  >
                    <small>
                      {event.participant_name ??
                        (event.role === 'host' ? snapshot.hostName : snapshot.guestName)}
                    </small>
                    <p>{event.content}</p>
                  </article>
                ))
              ) : (
                <p className={styles.muted}>Say something to everyone in the room.</p>
              )}
              {typingNames.length > 0 && (
                <div className={styles.typing} role="status" aria-live="polite">
                  <span>
                    {typingNames.join(', ')} {typingNames.length === 1 ? 'is' : 'are'} typing…
                  </span>
                  <span className={styles.typingDots} aria-hidden="true">
                    <i />
                    <i />
                    <i />
                  </span>
                </div>
              )}
            </div>
            <div className={styles.chatBottom}>
              <div className={styles.reactions} role="group" aria-label="Quick reactions">
                {emojis.map((emoji) => (
                  <RippleButton
                    key={emoji}
                    type="button"
                    className={styles.reactionButton}
                    rippleColor="rgba(255,179,182,0.42)"
                    aria-label={`Send ${emoji} reaction`}
                    disabled={!connected}
                    onClick={() => {
                      void send('reaction', emoji);
                    }}
                  >
                    {emoji}
                  </RippleButton>
                ))}
              </div>
              <form
                className={styles.composer}
                onSubmit={(event) => {
                  event.preventDefault();
                  if (message.trim()) void send('chat', message);
                }}
              >
                <input
                  aria-label="Chat message"
                  placeholder="Say something sweet…"
                  maxLength={500}
                  value={message}
                  onChange={(event) => {
                    const value = event.target.value;
                    setMessage(value);
                    updateTyping(value);
                  }}
                  onBlur={stopTyping}
                />
                <RippleButton
                  type="submit"
                  className={styles.sendButton}
                  rippleColor="rgba(255,250,249,0.5)"
                  aria-label="Send message"
                  disabled={!connected || !message.trim()}
                >
                  <LuSend aria-hidden="true" />
                </RippleButton>
              </form>
            </div>
          </section>
        </aside>
      </div>

      <BottomToolbar items={toolbarItems} />
      <footer className={styles.footer}>
        Private by invitation · Room expires {new Date(snapshot.expiresAt).toLocaleString()} · Use
        only media you have permission to share.
      </footer>
    </main>
  );
}
